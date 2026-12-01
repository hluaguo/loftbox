package acp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const catalogTimeout = 12 * time.Second

type nativeCatalog struct {
	state    string
	sessions map[string]SessionMeta
}

func (ac *agentConn) lockCatalog(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case ac.catalogGate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (ac *agentConn) unlockCatalog() { <-ac.catalogGate }

func nativeTaskID(agent, sessionID string) string {
	digest := sha256.Sum256([]byte(agent + "\x00" + sessionID))
	return "native-" + hex.EncodeToString(digest[:24])
}

func sortSessionSummaries(sessions []SessionSummary) {
	sort.Slice(sessions, func(i, j int) bool {
		a, b := sessions[i], sessions[j]
		if !a.Updated.Equal(b.Updated) {
			return a.Updated.After(b.Updated)
		}
		if !a.Created.Equal(b.Created) {
			return a.Created.After(b.Created)
		}
		return a.ID < b.ID
	})
}

func (m *Manager) refreshCatalogsAsync() {
	for _, name := range m.order {
		m.refreshCatalogAsync(name)
	}
}

func (m *Manager) refreshCatalogAsync(name string) {
	ac := m.agentConns[name]
	if ac == nil {
		return
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	if ac.discovering {
		ac.discoverAgain = true
		m.mu.Unlock()
		return
	}
	ac.discovering = true
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.wg.Done()
		for {
			m.refreshCatalog(m.ctx, name)
			m.mu.Lock()
			if m.closed || !ac.discoverAgain {
				ac.discovering = false
				m.mu.Unlock()
				return
			}
			ac.discoverAgain = false
			m.mu.Unlock()
		}
	}()
}

func (m *Manager) refreshCatalog(ctx context.Context, name string) {
	ac := m.agentConns[name]
	ctx, cancel := context.WithTimeout(ctx, catalogTimeout)
	defer cancel()
	if err := ac.lockCatalog(ctx); err != nil {
		m.catalogFailed(name, nil, err)
		return
	}
	defer ac.unlockCatalog()
	if err := m.checkVault(ac); err != nil {
		m.setCatalog(name, nil, nativeCatalog{state: "locked"})
		return
	}
	conn, init, err := m.ensureConn(ctx, name)
	if err != nil {
		m.catalogFailed(name, nil, err)
		return
	}
	if init.AgentCapabilities.Meta.LoftboxAccount && ac.spec.SignIn == "user" {
		m.refreshProviderAccountAsync(name)
	}
	if !init.AgentCapabilities.LoadSession || init.AgentCapabilities.SessionCapabilities.List == nil {
		m.setCatalog(name, conn, nativeCatalog{state: "unsupported"})
		return
	}
	sessions, err := m.listNative(ctx, conn, name)
	if err != nil {
		m.catalogFailed(name, conn, err)
		return
	}
	m.setCatalog(name, conn, nativeCatalog{state: "listed", sessions: sessions})
}

func (m *Manager) listNative(ctx context.Context, conn *Conn, agent string) (map[string]SessionMeta, error) {
	params := ListSessionsParams{Cwd: m.cfg.WorkspaceDir}
	out := make(map[string]SessionMeta)
	cursors := make(map[string]bool)
	for {
		var res ListSessionsResult
		if err := conn.Call(ctx, "session/list", params, &res); err != nil {
			return nil, err
		}
		for _, item := range res.Sessions {
			if item.SessionID == "" || !filepath.IsAbs(item.Cwd) || filepath.Clean(item.Cwd) != filepath.Clean(params.Cwd) {
				continue
			}
			id := nativeTaskID(agent, item.SessionID)
			ignored, err := m.cfg.Sessions.nativeIgnored(id)
			if err != nil {
				return nil, err
			}
			if ignored {
				continue
			}
			updated, _ := time.Parse(time.RFC3339Nano, item.UpdatedAt)
			title := strings.Join(strings.Fields(item.Title), " ")
			if runes := []rune(title); len(runes) > 120 {
				title = string(runes[:120])
			}
			if title == "" {
				title = "Saved task"
			}
			meta := SessionMeta{ID: id, Agent: agent, AgentSessionID: item.SessionID, Title: title, Created: updated, Updated: updated, Imported: true}
			if prev, ok := out[id]; !ok || meta.Updated.After(prev.Updated) {
				out[id] = meta
			}
		}
		if res.NextCursor == "" {
			return out, nil
		}
		if cursors[res.NextCursor] {
			return nil, errors.New("session/list returned a repeated cursor")
		}
		cursors[res.NextCursor] = true
		params.Cursor = res.NextCursor
	}
}

func (m *Manager) catalogFailed(name string, conn *Conn, err error) {
	state := "unavailable"
	if authRequired(err) && m.agentConns[name].spec.SignIn == "user" {
		state = "sign-in"
		m.noteSignIn(name, err)
	}
	m.cfg.Log.Warn("agent session catalog unavailable", "agent", name, "state", state)
	m.mu.Lock()
	defer m.mu.Unlock()
	if conn != nil && m.agentConns[name].conn != conn {
		return
	}
	old := m.catalogs[name]
	old.state = state
	m.catalogs[name] = old
}

func (m *Manager) setCatalog(name string, conn *Conn, catalog nativeCatalog) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || (conn != nil && m.agentConns[name].conn != conn) {
		return
	}
	if len(catalog.sessions) > 0 {
		metas, err := m.cfg.Sessions.List()
		if err != nil {
			m.cfg.Log.Warn("match saved agent sessions", "agent", name, "err", err)
			return
		}
		for _, meta := range metas {
			if meta.Agent == name {
				delete(catalog.sessions, nativeTaskID(name, meta.AgentSessionID))
			}
		}
	}
	old := m.catalogs[name]
	m.catalogs[name] = catalog
	if !maps.Equal(old.sessions, catalog.sessions) {
		m.broadcastSessionsLocked()
	}
}

func (m *Manager) broadcastSessionsLocked() {
	sessions, err := m.listSessionsLocked()
	if err != nil {
		m.cfg.Log.Warn("list sessions", "err", err)
		return
	}
	m.broadcastAllLocked(wsServerMsg{Type: "sessions", Sessions: &sessions})
}

func (m *Manager) clearNativeCatalog(name string) {
	m.setCatalog(name, nil, nativeCatalog{state: "not-checked"})
}

func (m *Manager) nativeMetaLocked(id string) (SessionMeta, bool) {
	for _, catalog := range m.catalogs {
		if meta, ok := catalog.sessions[id]; ok {
			return meta, true
		}
	}
	return SessionMeta{}, false
}

func (s *SessionStore) nativeIgnored(id string) (bool, error) {
	if !validID(id) {
		return false, fmt.Errorf("invalid native task id %q", id)
	}
	_, err := s.root.Stat(id + ".ignored")
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

func (s *SessionStore) ignoreNative(id string) error {
	if !validID(id) {
		return fmt.Errorf("invalid native task id %q", id)
	}
	f, err := s.root.Create(id+".ignored", 0o600)
	if err != nil {
		return fmt.Errorf("record internal session: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("record internal session: %w", err)
	}
	return nil
}
