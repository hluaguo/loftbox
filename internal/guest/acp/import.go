package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
)

const importTimeout = 2 * time.Minute

type nativeImport struct {
	conn  *Conn
	store *SessionStore
	file  *os.File
	meta  SessionMeta
	err   error
}

func (s *SessionStore) beginNativeImport(meta SessionMeta, conn *Conn) (*nativeImport, error) {
	if !validID(meta.ID) {
		return nil, fmt.Errorf("invalid session id %q", meta.ID)
	}
	f, err := s.root.Create(meta.ID+".import", 0o600)
	if err != nil {
		return nil, fmt.Errorf("prepare session import: %w", err)
	}
	p := &nativeImport{conn: conn, store: s, file: f, meta: meta}
	if err := writeJSONLine(f, sessionHeader(meta, nil, nil, nil)); err != nil {
		p.abort()
		return nil, err
	}
	return p, nil
}

func (p *nativeImport) record(update json.RawMessage) {
	if p.err != nil {
		return
	}
	p.err = writeJSONLine(p.file, storeLine{Type: "update", Update: update})
}

func (p *nativeImport) finish(res LoadSessionResult) error {
	if p.err != nil {
		return p.err
	}
	if err := writeJSONLine(p.file, storeLine{Type: "config", ConfigOptions: res.ConfigOptions, Modes: res.Modes, Models: res.Models}); err != nil {
		return err
	}
	if err := p.file.Sync(); err != nil {
		return fmt.Errorf("sync imported session: %w", err)
	}
	if err := p.file.Close(); err != nil {
		return fmt.Errorf("close imported session: %w", err)
	}
	if err := p.store.root.RenameNew(p.meta.ID+".import", p.meta.ID+".jsonl"); err != nil {
		return fmt.Errorf("publish imported session: %w", err)
	}
	return nil
}

func (p *nativeImport) abort() {
	_ = p.file.Close()
	_ = p.store.root.Remove(p.meta.ID + ".import")
}

func (m *Manager) adoptNative(ctx context.Context, id string) error {
	m.mu.Lock()
	meta, found := m.nativeMetaLocked(id)
	m.mu.Unlock()
	if !found {
		return nil
	}
	ac := m.agentConns[meta.Agent]
	ctx, cancel := context.WithTimeout(ctx, importTimeout)
	defer cancel()
	if err := ac.lockCatalog(ctx); err != nil {
		return err
	}
	defer ac.unlockCatalog()
	m.mu.Lock()
	meta, found = m.nativeMetaLocked(id)
	closed := m.closed
	if found && !closed {
		m.wg.Add(1)
	}
	m.mu.Unlock()
	if !found {
		return nil
	}
	if closed {
		return errors.New("acp manager closed")
	}
	defer m.wg.Done()
	conn, init, err := m.ensureConn(ctx, meta.Agent)
	if err != nil {
		return err
	}
	if !init.AgentCapabilities.LoadSession {
		return fmt.Errorf("agent %q does not support loadSession", meta.Agent)
	}
	key := agentSessKey{agent: meta.Agent, agentSessionID: meta.AgentSessionID}
	m.mu.Lock()
	p, err := m.cfg.Sessions.beginNativeImport(meta, conn)
	if err == nil {
		m.imports[key] = p
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	defer p.abort()
	var res LoadSessionResult
	err = conn.Call(ctx, "session/load", LoadSessionParams{SessionID: meta.AgentSessionID, Cwd: m.cfg.WorkspaceDir, McpServers: m.mcpServers()}, &res)
	if authRequired(err) {
		m.noteSignIn(meta.Agent, err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.imports, key)
	if err != nil {
		return fmt.Errorf("load saved task from %s: %w", ac.spec.Label, err)
	}
	if m.closed || ac.conn != conn {
		return errors.New("agent connection changed while loading saved task")
	}
	if err := p.finish(res); err != nil {
		return err
	}
	ls := &liveSession{meta: meta, configOptions: res.ConfigOptions, modes: res.Modes, models: res.Models, loadedOnConn: conn}
	m.sessions[id] = ls
	m.byAgentSess[key] = ls
	delete(m.catalogs[meta.Agent].sessions, id)
	summary := m.summaryLocked(ls)
	m.broadcastAllLocked(wsServerMsg{Type: "session.summary", ID: id, Summary: &summary})
	return nil
}
