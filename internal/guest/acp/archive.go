package acp

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"

	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

var ErrSessionNotActive = errors.New("task is not running")

func managementSession(summary SessionSummary) sessionarchive.Session {
	history := sessionarchive.HistoryCaptured
	if summary.HistoryPending {
		history = sessionarchive.HistoryPending
	}
	return sessionarchive.Session{ID: summary.ID, Agent: summary.Agent, Created: summary.Created, Updated: summary.Updated, Busy: summary.Busy, AwaitingApproval: summary.PendingPermission != nil, History: history}
}

func (m *Manager) Inventory() (sessionarchive.Inventory, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sessions, err := m.listSessionsLocked()
	if err != nil {
		return sessionarchive.Inventory{}, err
	}
	inv := sessionarchive.Inventory{Sessions: make([]sessionarchive.Session, 0, len(sessions)), Agents: make([]sessionarchive.Coverage, 0, len(m.order))}
	for _, s := range sessions {
		inv.Sessions = append(inv.Sessions, managementSession(s))
	}
	for _, name := range m.order {
		state := m.catalogs[name].state
		if state == "" {
			state = "not-checked"
		}
		if m.agentConns[name].needsSignIn {
			state = "sign-in"
		}
		inv.Agents = append(inv.Agents, sessionarchive.Coverage{Agent: name, State: state})
	}
	return inv, nil
}

func (m *Manager) CancelActive(ctx context.Context, id string) error {
	m.mu.Lock()
	ls := m.sessions[id]
	active := ls != nil && ls.busy
	m.mu.Unlock()
	if !active {
		return ErrSessionNotActive
	}
	return m.Cancel(ctx, id)
}

func (m *Manager) captureNative(ctx context.Context) error {
	for _, agent := range m.order {
		if err := ctx.Err(); err != nil {
			return err
		}
		m.refreshCatalog(ctx, agent)
	}
	sessions, err := m.ListSessions()
	if err != nil {
		return err
	}
	for _, s := range sessions {
		if !s.HistoryPending {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := m.adoptNative(ctx, s.ID); err != nil {
			m.cfg.Log.Warn("saved task history could not be captured", "agent", s.Agent, "session", s.ID)
		}
	}
	return nil
}

func (m *Manager) WriteArchive(ctx context.Context, w io.Writer, owner tenant.ID, includeNative bool) error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return errors.New("acp manager closed")
	}
	m.wg.Add(1)
	m.mu.Unlock()
	defer m.wg.Done()
	if includeNative {
		if err := m.captureNative(ctx); err != nil {
			return err
		}
	}
	inv, err := m.Inventory()
	if err != nil {
		return err
	}
	m.mu.Lock()
	ids, err := m.cfg.Sessions.sessionIDs()
	m.mu.Unlock()
	if err != nil {
		return err
	}
	sort.Strings(ids)
	manifest := sessionarchive.Manifest{Version: sessionarchive.Version, Tenant: owner, CapturedAt: m.cfg.Clock.Now(), Agents: inv.Agents, Sessions: make([]sessionarchive.Entry, 0, len(ids)+len(inv.Sessions))}
	remaining := make(map[string]sessionarchive.Session)
	for _, session := range inv.Sessions {
		remaining[session.ID] = session
	}
	zw := zip.NewWriter(w)
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return err
		}
		entry, err := m.writeSessionSnapshot(zw, id)
		if err != nil {
			return err
		}
		manifest.Sessions = append(manifest.Sessions, entry)
		delete(remaining, id)
	}
	for _, session := range remaining {
		session.History = sessionarchive.HistoryPending
		manifest.Sessions = append(manifest.Sessions, sessionarchive.Entry{Session: session})
	}
	sort.Slice(manifest.Sessions, func(i, j int) bool { return manifest.Sessions[i].ID < manifest.Sessions[j].ID })
	part, err := zw.Create(sessionarchive.ManifestName)
	if err != nil {
		return fmt.Errorf("create backup manifest: %w", err)
	}
	if err := json.NewEncoder(part).Encode(manifest); err != nil {
		return fmt.Errorf("write backup manifest: %w", err)
	}
	if err := zw.Close(); err != nil {
		return fmt.Errorf("finish backup: %w", err)
	}
	return nil
}

func (m *Manager) openSessionSnapshot(id string) (*os.File, int64, sessionarchive.Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	meta, metaErr := m.cfg.Sessions.Summary(id)
	summary := sessionarchive.Session{ID: id, History: sessionarchive.HistoryUnreadable}
	if metaErr == nil {
		summary = managementSession(SessionSummary{ID: id, Agent: meta.Agent, Created: meta.Created, Updated: meta.Updated, PendingPermission: m.pendingPermissionLocked(id)})
		if ls := m.sessions[id]; ls != nil {
			summary.Busy = ls.busy
		}
	}
	f, err := m.cfg.Sessions.root.Open(id + ".jsonl")
	if err != nil {
		return nil, 0, summary, fmt.Errorf("open session snapshot: %w", err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, summary, fmt.Errorf("size session snapshot: %w", err)
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, 0, summary, errors.New("session log is not a regular file")
	}
	return f, info.Size(), summary, nil
}

func (m *Manager) writeSessionSnapshot(zw *zip.Writer, id string) (sessionarchive.Entry, error) {
	f, size, summary, err := m.openSessionSnapshot(id)
	if err != nil {
		return sessionarchive.Entry{}, err
	}
	defer f.Close()
	part, err := zw.Create(sessionarchive.EntryName(id))
	if err != nil {
		return sessionarchive.Entry{}, fmt.Errorf("create session snapshot: %w", err)
	}
	hash := sha256.New()
	if _, err := io.CopyN(io.MultiWriter(part, hash), f, size); err != nil {
		return sessionarchive.Entry{}, fmt.Errorf("write session snapshot: %w", err)
	}
	return sessionarchive.Entry{Session: summary, Bytes: size, SHA256: hex.EncodeToString(hash.Sum(nil))}, nil
}
