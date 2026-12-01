package acp

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"loftbox/internal/guest/setup"
	"loftbox/internal/guest/vault"
	"loftbox/internal/shared/clock"
)

type Config struct {
	Agents       []setup.RuntimeAgent
	DefaultAgent string
	WorkspaceDir string
	McpServers   []McpServer
	Sessions     *SessionStore
	Clock        clock.Clock
	Log          *slog.Logger
	OnInput      func(time.Time)
	OnBusy       func(bool)
	Vault        VaultControl
}

type AgentStatus struct {
	Name              string           `json:"name"`
	Label             string           `json:"label"`
	SignIn            string           `json:"signIn"`
	Ready             bool             `json:"ready"`
	Connected         bool             `json:"connected"`
	Default           bool             `json:"default,omitempty"`
	AuthMethods       []AuthMethod     `json:"authMethods,omitempty"`
	NeedsSignIn       bool             `json:"needsSignIn,omitempty"`
	AccountManagement bool             `json:"accountManagement,omitempty"`
	ProviderAccount   *ProviderAccount `json:"providerAccount,omitempty"`
	Vault             vault.State      `json:"vault,omitempty"`
	VaultID           string           `json:"vaultId,omitempty"`
}

type SessionSummary struct {
	ID                string             `json:"id"`
	Agent             string             `json:"agent"`
	Title             string             `json:"title"`
	Created           time.Time          `json:"created"`
	Updated           time.Time          `json:"updated"`
	Busy              bool               `json:"busy"`
	PendingPermission *PendingPermission `json:"pendingPermission,omitempty"`
	HistoryPending    bool               `json:"historyPending,omitempty"`
}

type PendingPermission struct {
	RequestID string `json:"requestId"`
	Title     string `json:"title,omitempty"`
}

type SessionSnapshot struct {
	Meta          SessionMeta
	ConfigOptions []json.RawMessage
	Modes         json.RawMessage
	Models        json.RawMessage
	Busy          bool
	Updates       []json.RawMessage
	Events        []SessionEvent
	PendingPerms  []PermissionPrompt
	Pending       *PendingPermission
}

type PermissionPrompt struct {
	ID        string             `json:"id"`
	RequestID string             `json:"requestId"`
	Title     string             `json:"title,omitempty"`
	ToolCall  json.RawMessage    `json:"toolCall"`
	Options   []PermissionOption `json:"options"`
}

type agentConn struct {
	spec              setup.RuntimeAgent
	dialMu            sync.Mutex
	conn              *Conn
	init              InitializeResult
	needsSignIn       bool
	accountMu         sync.Mutex
	accountChecking   bool
	accountManagement bool
	providerAccount   *ProviderAccount
	vaultMu           sync.Mutex
	catalogGate       chan struct{}
	discovering       bool
	discoverAgain     bool
}

type agentSessKey struct {
	agent          string
	agentSessionID string
}

type liveSession struct {
	meta          SessionMeta
	configOptions []json.RawMessage
	modes         json.RawMessage
	models        json.RawMessage
	busy          bool
	loadedOnConn  *Conn
	loading       *Conn
	loadMu        sync.Mutex
}

type pendingPerm struct {
	prompt PermissionPrompt
	ch     chan PermissionOutcome
	once   sync.Once
}

type Manager struct {
	ctx        context.Context
	cfg        Config
	specs      map[string]setup.RuntimeAgent
	order      []string
	agentConns map[string]*agentConn

	closeOnce sync.Once
	closedCh  chan struct{}
	wg        sync.WaitGroup
	closed    bool

	mu           sync.Mutex
	sessions     map[string]*liveSession
	byAgentSess  map[agentSessKey]*liveSession
	catalogs     map[string]nativeCatalog
	imports      map[agentSessKey]*nativeImport
	pendingPerms map[string]*pendingPerm
	subscribers  map[string]map[*wsSubscriber]struct{}
	clients      map[*wsSubscriber]struct{}
	elicitations map[string]*pendingElicitation
	lastBusy     bool
}

func NewManager(ctx context.Context, cfg Config) (*Manager, error) {
	if cfg.Sessions == nil {
		return nil, errors.New("nil session store")
	}
	if cfg.Clock == nil {
		cfg.Clock = clock.Real{}
	}
	if cfg.Log == nil {
		cfg.Log = slog.Default()
	}
	specs := make(map[string]setup.RuntimeAgent, len(cfg.Agents))
	agentConns := make(map[string]*agentConn, len(cfg.Agents))
	order := make([]string, 0, len(cfg.Agents))
	for _, a := range cfg.Agents {
		if a.Name == "" {
			return nil, errors.New("empty agent name")
		}
		if _, dup := specs[a.Name]; dup {
			return nil, fmt.Errorf("duplicate agent %q", a.Name)
		}
		specs[a.Name] = a
		agentConns[a.Name] = &agentConn{spec: a, catalogGate: make(chan struct{}, 1)}
		order = append(order, a.Name)
	}
	if cfg.DefaultAgent == "" && len(order) > 0 {
		cfg.DefaultAgent = order[0]
	}
	if len(order) > 0 {
		if _, ok := specs[cfg.DefaultAgent]; !ok {
			return nil, fmt.Errorf("unknown default agent %q", cfg.DefaultAgent)
		}
	}
	return &Manager{
		ctx:          ctx,
		closedCh:     make(chan struct{}),
		cfg:          cfg,
		specs:        specs,
		order:        order,
		agentConns:   agentConns,
		sessions:     make(map[string]*liveSession),
		byAgentSess:  make(map[agentSessKey]*liveSession),
		catalogs:     make(map[string]nativeCatalog),
		imports:      make(map[agentSessKey]*nativeImport),
		pendingPerms: make(map[string]*pendingPerm),
		subscribers:  make(map[string]map[*wsSubscriber]struct{}),
		clients:      make(map[*wsSubscriber]struct{}),
		elicitations: make(map[string]*pendingElicitation),
	}, nil
}

func (m *Manager) Close() error {
	m.closeOnce.Do(func() {
		m.mu.Lock()
		m.closed = true
		m.mu.Unlock()
		m.wg.Wait()

		m.mu.Lock()
		conns := make([]*Conn, 0, len(m.agentConns))
		for _, ac := range m.agentConns {
			if ac.conn != nil {
				conns = append(conns, ac.conn)
			}
		}
		m.mu.Unlock()

		for _, c := range conns {
			_ = c.Close()
		}
		for _, c := range conns {
			c.waitReadLoop()
		}
		close(m.closedCh)
	})
	<-m.closedCh
	return nil
}

func (m *Manager) Agents() []AgentStatus {
	vaults := make(map[string]vault.State, len(m.order))
	for _, name := range m.order {
		vaults[name] = m.vaultState(m.agentConns[name])
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]AgentStatus, 0, len(m.order))
	for _, name := range m.order {
		ac := m.agentConns[name]
		_, err := os.Stat(ac.spec.Socket)
		out = append(out, AgentStatus{
			Vault:             vaults[name],
			VaultID:           ac.spec.VaultID,
			Name:              ac.spec.Name,
			Label:             ac.spec.Label,
			SignIn:            ac.spec.SignIn,
			Ready:             err == nil,
			Connected:         ac.conn != nil,
			Default:           ac.spec.Name == m.cfg.DefaultAgent,
			AuthMethods:       ac.init.AuthMethods,
			NeedsSignIn:       ac.needsSignIn,
			AccountManagement: ac.accountManagement && (vaults[name] == "" || vaults[name] == vault.Open),
			ProviderAccount:   visibleProviderAccount(ac, vaults[name]),
		})
	}
	return out
}

func (m *Manager) Busy() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, ls := range m.sessions {
		if ls.busy {
			return true
		}
	}
	return false
}

func (m *Manager) ListSessions() ([]SessionSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.listSessionsLocked()
}

func (m *Manager) listSessionsLocked() ([]SessionSummary, error) {
	metas, err := m.cfg.Sessions.List()
	if err != nil {
		return nil, err
	}
	out := make([]SessionSummary, 0, len(metas))
	known := make(map[agentSessKey]bool, len(metas))
	for _, meta := range metas {
		known[agentSessKey{agent: meta.Agent, agentSessionID: meta.AgentSessionID}] = true
		busy := false
		if ls, ok := m.sessions[meta.ID]; ok {
			busy = ls.busy
			if ls.meta.Title != "" {
				meta.Title = ls.meta.Title
			}
			if ls.meta.Updated.After(meta.Updated) {
				meta.Updated = ls.meta.Updated
			}
		}
		out = append(out, SessionSummary{
			ID:                meta.ID,
			Agent:             meta.Agent,
			Title:             meta.Title,
			Created:           meta.Created,
			Updated:           meta.Updated,
			Busy:              busy,
			PendingPermission: m.pendingPermissionLocked(meta.ID),
		})
	}
	for _, catalog := range m.catalogs {
		for _, meta := range catalog.sessions {
			if !known[agentSessKey{agent: meta.Agent, agentSessionID: meta.AgentSessionID}] {
				out = append(out, SessionSummary{ID: meta.ID, Agent: meta.Agent, Title: meta.Title, Created: meta.Created, Updated: meta.Updated, HistoryPending: true})
			}
		}
	}
	sortSessionSummaries(out)
	return out, nil
}

func (m *Manager) summaryLocked(ls *liveSession) SessionSummary {
	meta := ls.meta
	return SessionSummary{ID: meta.ID, Agent: meta.Agent, Title: meta.Title, Created: meta.Created, Updated: meta.Updated, Busy: ls.busy, PendingPermission: m.pendingPermissionLocked(meta.ID)}
}

func (m *Manager) pendingPermissionLocked(sessionID string) *PendingPermission {
	for _, pp := range m.pendingPerms {
		if pp.prompt.ID == sessionID {
			return &PendingPermission{RequestID: pp.prompt.RequestID, Title: pp.prompt.Title}
		}
	}
	return nil
}

func toolCallTitle(call json.RawMessage) string {
	var parsed struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(call, &parsed); err != nil {
		return ""
	}
	return parsed.Title
}

func (m *Manager) NewSession(ctx context.Context, agentName, title string) (SessionSnapshot, error) {
	if agentName == "" {
		agentName = m.cfg.DefaultAgent
	}
	ac, ok := m.agentConns[agentName]
	if !ok {
		return SessionSnapshot{}, fmt.Errorf("unknown agent %q", agentName)
	}
	if err := ac.lockCatalog(ctx); err != nil {
		return SessionSnapshot{}, err
	}
	defer ac.unlockCatalog()
	conn, _, err := m.ensureConn(ctx, agentName)
	if err != nil {
		return SessionSnapshot{}, err
	}
	var res NewSessionResult
	err = conn.Call(ctx, "session/new", NewSessionParams{
		Cwd:        m.cfg.WorkspaceDir,
		McpServers: m.mcpServers(),
	}, &res)
	m.noteSignIn(agentName, err)
	if err != nil {
		return SessionSnapshot{}, fmt.Errorf("session/new %s: %w", agentName, err)
	}
	if res.SessionID == "" {
		return SessionSnapshot{}, fmt.Errorf("session/new %s returned empty sessionId", agentName)
	}
	id, err := randomID(12)
	if err != nil {
		return SessionSnapshot{}, err
	}
	now := m.cfg.Clock.Now()
	meta := SessionMeta{
		ID:             id,
		Agent:          agentName,
		AgentSessionID: res.SessionID,
		Title:          strings.TrimSpace(title),
		Created:        now,
		Updated:        now,
	}
	m.mu.Lock()
	if err := m.cfg.Sessions.Create(meta, res.ConfigOptions, res.Modes, res.Models); err != nil {
		m.mu.Unlock()
		return SessionSnapshot{}, err
	}
	ls := &liveSession{
		meta:          meta,
		configOptions: res.ConfigOptions,
		modes:         res.Modes,
		models:        res.Models,
		loadedOnConn:  conn,
	}
	m.sessions[id] = ls
	m.byAgentSess[agentSessKey{agent: agentName, agentSessionID: res.SessionID}] = ls
	delete(m.catalogs[agentName].sessions, nativeTaskID(agentName, res.SessionID))
	m.mu.Unlock()

	return SessionSnapshot{
		Meta:          meta,
		ConfigOptions: res.ConfigOptions,
		Modes:         res.Modes,
		Models:        res.Models,
	}, nil
}

func (m *Manager) AttachSession(id string, sub *wsSubscriber) (SessionSnapshot, error) {
	if err := m.adoptNative(m.ctx, id); err != nil {
		return SessionSnapshot{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.attachSessionLocked(id, sub)
}

func (m *Manager) attachSessionLocked(id string, sub *wsSubscriber) (SessionSnapshot, error) {
	sl, err := m.cfg.Sessions.Read(id)
	if err != nil {
		return SessionSnapshot{}, err
	}

	if sub != nil {
		m.unsubscribeAllLocked(sub)
		if m.subscribers[id] == nil {
			m.subscribers[id] = make(map[*wsSubscriber]struct{})
		}
		m.subscribers[id][sub] = struct{}{}
		sub.attachedSession = id
	}

	ls, ok := m.sessions[id]
	if !ok {
		ls = &liveSession{
			meta:          sl.Meta,
			configOptions: sl.ConfigOptions,
			modes:         sl.Modes,
			models:        sl.Models,
		}
		m.sessions[id] = ls
		m.byAgentSess[agentSessKey{agent: sl.Meta.Agent, agentSessionID: sl.Meta.AgentSessionID}] = ls
	} else {
		sl.Meta = ls.meta
		sl.ConfigOptions = ls.configOptions
		sl.Modes = ls.modes
		sl.Models = ls.models
	}

	var pending []PermissionPrompt
	for _, pp := range m.pendingPerms {
		if pp.prompt.ID == id {
			pending = append(pending, pp.prompt)
		}
	}

	return SessionSnapshot{
		Meta:          sl.Meta,
		ConfigOptions: sl.ConfigOptions,
		Modes:         sl.Modes,
		Models:        sl.Models,
		Busy:          ls.busy,
		Updates:       sl.Updates,
		Events:        sl.Events,
		PendingPerms:  pending,
		Pending:       m.pendingPermissionLocked(id),
	}, nil
}

func (m *Manager) Unsubscribe(sub *wsSubscriber) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.unsubscribeAllLocked(sub)
}

func (m *Manager) unsubscribeAllLocked(sub *wsSubscriber) {
	if sub.attachedSession == "" {
		return
	}
	if set, ok := m.subscribers[sub.attachedSession]; ok {
		delete(set, sub)
		if len(set) == 0 {
			delete(m.subscribers, sub.attachedSession)
		}
	}
	sub.attachedSession = ""
}

func (m *Manager) logWrite(sessionID, op string, err error) {
	if err == nil {
		return
	}
	m.cfg.Log.Warn("session log write failed",
		"session", sessionID,
		"op", op,
		"err", err,
		"consequence", "if the write left a partial line the session can no longer be replayed")
}

func (m *Manager) StartPrompt(sessionID string, blocks []json.RawMessage) error {
	return m.startPrompt(sessionID, blocks, "")
}

func (m *Manager) startPrompt(sessionID string, blocks []json.RawMessage, requestID string) error {
	if len(blocks) == 0 {
		return errors.New("empty prompt")
	}
	ls, err := m.loadLiveSession(sessionID)
	if err != nil {
		return err
	}

	now := m.cfg.Clock.Now()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return errors.New("acp manager closed")
	}
	if ls.busy {
		m.mu.Unlock()
		return errors.New("session is busy")
	}
	ls.busy = true
	m.wg.Add(1)
	m.notifyBusyLocked()

	if ls.meta.Title == "" {
		if derived := deriveTitle(blocks); derived != "" {
			ls.meta.Title = derived
			if werr := m.cfg.Sessions.AppendTitle(sessionID, now, derived); werr != nil {
				m.logWrite(sessionID, "title", werr)
			}
		}
	}

	ls.meta.Updated = now
	if werr := m.cfg.Sessions.AppendTurnStarted(sessionID, now); werr != nil {
		m.logWrite(sessionID, "turn start", werr)
	}
	m.broadcastTurnLocked(ls, wsServerMsg{Status: "started", Busy: boolPtr(true), RequestID: requestID, At: now.Format(time.RFC3339Nano)})
	for _, block := range blocks {
		upd, merr := json.Marshal(struct {
			SessionUpdate string          `json:"sessionUpdate"`
			Content       json.RawMessage `json:"content"`
		}{
			SessionUpdate: "user_message_chunk",
			Content:       block,
		})
		if merr != nil {
			continue
		}
		ls.meta.Updated = now
		if werr := m.cfg.Sessions.AppendUpdate(sessionID, now, upd); werr != nil {
			m.logWrite(sessionID, "prompt", werr)
		}
		m.broadcastLocked(sessionID, wsServerMsg{
			Type:   "update",
			ID:     sessionID,
			Update: upd,
			At:     now.Format(time.RFC3339Nano),
		})
	}
	m.mu.Unlock()

	go m.runPrompt(ls, blocks)
	return nil
}

func (m *Manager) runPrompt(ls *liveSession, blocks []json.RawMessage) {
	defer m.wg.Done()
	id := ls.meta.ID
	var res PromptResult
	conn, err := m.ensureSessionLoaded(m.ctx, ls)
	if err == nil {
		err = conn.Call(m.ctx, "session/prompt", PromptParams{
			SessionID: ls.meta.AgentSessionID,
			Prompt:    blocks,
		}, &res)
	}
	m.noteSignIn(ls.meta.Agent, err)

	now := m.cfg.Clock.Now()
	m.mu.Lock()
	ls.busy = false
	ls.meta.Updated = now
	m.notifyBusyLocked()
	if err != nil {
		msg := m.turnError(ls.meta.Agent, err)
		if werr := m.cfg.Sessions.AppendTurn(id, now, "", msg); werr != nil {
			m.logWrite(id, "turn", werr)
		}
		m.broadcastTurnLocked(ls, wsServerMsg{
			Status: "error",
			Error:  msg,
			Busy:   boolPtr(false),
			At:     now.Format(time.RFC3339Nano),
		})
		m.mu.Unlock()
		return
	}

	status := turnStatus(res.StopReason, "")
	if werr := m.cfg.Sessions.AppendTurn(id, now, res.StopReason, ""); werr != nil {
		m.logWrite(id, "turn", werr)
	}
	m.broadcastTurnLocked(ls, wsServerMsg{
		Status:     status,
		StopReason: res.StopReason,
		Busy:       boolPtr(false),
		At:         now.Format(time.RFC3339Nano),
	})
	m.mu.Unlock()
}

func (m *Manager) Cancel(ctx context.Context, sessionID string) error {
	m.mu.Lock()
	_, pending := m.nativeMetaLocked(sessionID)
	m.mu.Unlock()
	if pending {
		return nil
	}
	ls, err := m.loadLiveSession(sessionID)
	if err != nil {
		return err
	}

	m.mu.Lock()
	ac := m.agentConns[ls.meta.Agent]
	var conn *Conn
	if ac != nil {
		conn = ac.conn
	}
	for reqID, pp := range m.pendingPerms {
		if pp.prompt.ID == sessionID {
			m.resolvePermissionLocked(reqID, pp, PermissionOutcome{Outcome: "cancelled"})
		}
	}
	m.mu.Unlock()

	if conn == nil {
		return nil
	}
	if err := conn.Notify("session/cancel", CancelParams{SessionID: ls.meta.AgentSessionID}); err != nil {
		return fmt.Errorf("session/cancel: %w", err)
	}
	_ = ctx
	return nil
}

func (m *Manager) ResolvePermission(sessionID, requestID string, outcome PermissionOutcome) error {
	m.mu.Lock()
	pp, ok := m.pendingPerms[requestID]
	if ok && sessionID != "" && pp.prompt.ID != sessionID {
		ok = false
	}
	if ok {
		m.resolvePermissionLocked(requestID, pp, outcome)
	}
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("unknown permission request %q", requestID)
	}
	return nil
}

func (m *Manager) resolvePermissionLocked(requestID string, pp *pendingPerm, outcome PermissionOutcome) {
	delete(m.pendingPerms, requestID)
	now := m.cfg.Clock.Now()
	if werr := m.cfg.Sessions.AppendPermissionOutcome(pp.prompt.ID, now, requestID, outcome); werr != nil {
		m.logWrite(pp.prompt.ID, "permission resolution", werr)
	}
	msg := wsServerMsg{Type: "permission.resolved", ID: pp.prompt.ID, RequestID: requestID, Outcome: &outcome, At: now.Format(time.RFC3339Nano)}
	if ls := m.sessions[pp.prompt.ID]; ls != nil {
		summary := m.summaryLocked(ls)
		msg.Summary = &summary
	}
	m.broadcastAllLocked(msg)
	pp.resolve(outcome)
}

func (m *Manager) SetConfigOption(ctx context.Context, sessionID, configID, value string) ([]json.RawMessage, error) {
	ls, err := m.loadLiveSession(sessionID)
	if err != nil {
		return nil, err
	}
	conn, err := m.ensureSessionLoaded(ctx, ls)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	useLegacyMode := configID == "mode" && len(ls.configOptions) == 0 && len(ls.modes) > 0
	m.mu.Unlock()

	now := m.cfg.Clock.Now()
	if useLegacyMode {
		if err := conn.Call(ctx, "session/set_mode", SetModeParams{
			SessionID: ls.meta.AgentSessionID,
			ModeID:    value,
		}, nil); err != nil {
			return nil, fmt.Errorf("session/set_mode: %w", err)
		}
		m.mu.Lock()
		ls.meta.Updated = now
		if upd, uerr := json.Marshal(map[string]any{
			"sessionUpdate": "current_mode_update",
			"currentModeId": value,
		}); uerr == nil {
			if werr := m.cfg.Sessions.AppendUpdate(sessionID, now, upd); werr != nil {
				m.logWrite(sessionID, "mode", werr)
			}
			m.broadcastLocked(sessionID, wsServerMsg{
				Type:   "update",
				ID:     sessionID,
				Update: upd,
			})
		}
		m.mu.Unlock()
		return nil, nil
	}

	var res SetConfigOptionResult
	if err := conn.Call(ctx, "session/set_config_option", SetConfigOptionParams{
		SessionID: ls.meta.AgentSessionID,
		ConfigID:  configID,
		Value:     value,
	}, &res); err != nil {
		return nil, fmt.Errorf("session/set_config_option: %w", err)
	}

	m.mu.Lock()
	ls.configOptions = res.ConfigOptions
	ls.meta.Updated = now
	if werr := m.cfg.Sessions.AppendConfig(sessionID, now, res.ConfigOptions, nil, nil); werr != nil {
		m.logWrite(sessionID, "config", werr)
	}
	if upd, uerr := json.Marshal(struct {
		SessionUpdate string            `json:"sessionUpdate"`
		ConfigOptions []json.RawMessage `json:"configOptions"`
	}{
		SessionUpdate: "config_option_update",
		ConfigOptions: res.ConfigOptions,
	}); uerr == nil {
		m.broadcastLocked(sessionID, wsServerMsg{
			Type:   "update",
			ID:     sessionID,
			Update: upd,
		})
	}
	m.mu.Unlock()
	return res.ConfigOptions, nil
}

func (m *Manager) Authenticate(ctx context.Context, agentName, methodID string) (string, error) {
	if agentName == "" {
		agentName = m.cfg.DefaultAgent
	}
	spec, ok := m.specs[agentName]
	if !ok {
		return "", fmt.Errorf("unknown agent %q", agentName)
	}
	if spec.SignIn != "user" {
		return "", fmt.Errorf("agent %q uses %q sign-in, not user authenticate", agentName, spec.SignIn)
	}
	conn, init, err := m.ensureConn(ctx, agentName)
	if err != nil {
		return "", err
	}
	if methodID == "" && len(init.AuthMethods) > 0 {
		methodID = init.AuthMethods[0].ID
	}
	if methodID == "" {
		return "", fmt.Errorf("agent %q has no authMethods", agentName)
	}
	found := false
	for _, am := range init.AuthMethods {
		if am.ID == methodID {
			found = true
		}
		if am.ID == methodID && am.Type == "terminal" {
			return "", fmt.Errorf("auth method %q of agent %q runs in its sign-in terminal, /auth/%s/terminal", methodID, agentName, agentName)
		}
	}
	if !found {
		return "", fmt.Errorf("agent %q has no auth method %q", agentName, methodID)
	}
	if err := conn.Call(ctx, "authenticate", AuthenticateParams{MethodID: methodID}, nil); err != nil {
		return methodID, fmt.Errorf("authenticate %s: %w", agentName, err)
	}
	return methodID, nil
}

func (m *Manager) loadLiveSession(sessionID string) (*liveSession, error) {
	m.mu.Lock()
	ls, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if ok {
		return ls, nil
	}
	if err := m.adoptNative(m.ctx, sessionID); err != nil {
		return nil, err
	}
	sl, err := m.cfg.Sessions.Read(sessionID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if ls, ok := m.sessions[sessionID]; ok {
		return ls, nil
	}
	ls = &liveSession{
		meta:          sl.Meta,
		configOptions: sl.ConfigOptions,
		modes:         sl.Modes,
		models:        sl.Models,
	}
	m.sessions[sessionID] = ls
	m.byAgentSess[agentSessKey{agent: sl.Meta.Agent, agentSessionID: sl.Meta.AgentSessionID}] = ls
	return ls, nil
}

func (m *Manager) ensureSessionLoaded(ctx context.Context, ls *liveSession) (*Conn, error) {
	ls.loadMu.Lock()
	defer ls.loadMu.Unlock()
	conn, init, err := m.ensureConn(ctx, ls.meta.Agent)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	already := ls.loadedOnConn == conn
	m.mu.Unlock()
	if already {
		return conn, nil
	}
	if !init.AgentCapabilities.LoadSession {
		return nil, fmt.Errorf("agent %q does not support loadSession", ls.meta.Agent)
	}

	m.mu.Lock()
	ls.loading = conn
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		if ls.loading == conn {
			ls.loading = nil
		}
		m.mu.Unlock()
	}()

	var res LoadSessionResult
	err = conn.Call(ctx, "session/load", LoadSessionParams{
		SessionID:  ls.meta.AgentSessionID,
		Cwd:        m.cfg.WorkspaceDir,
		McpServers: m.mcpServers(),
	}, &res)
	if err != nil {
		return nil, fmt.Errorf("session/load %s: %w", ls.meta.Agent, err)
	}

	now := m.cfg.Clock.Now()
	m.mu.Lock()
	ls.loadedOnConn = conn
	if res.ConfigOptions != nil {
		ls.configOptions = res.ConfigOptions
	}
	if len(res.Modes) > 0 {
		ls.modes = res.Modes
	}
	if len(res.Models) > 0 {
		ls.models = res.Models
	}
	if res.ConfigOptions != nil || len(res.Modes) > 0 || len(res.Models) > 0 {
		if werr := m.cfg.Sessions.AppendConfig(ls.meta.ID, now, res.ConfigOptions, res.Modes, res.Models); werr != nil {
			m.logWrite(ls.meta.ID, "config", werr)
		}
	}
	m.mu.Unlock()
	return conn, nil
}

func (m *Manager) ensureConn(ctx context.Context, agentName string) (*Conn, InitializeResult, error) {
	ac, ok := m.agentConns[agentName]
	if !ok {
		return nil, InitializeResult{}, fmt.Errorf("unknown agent %q", agentName)
	}
	m.mu.Lock()
	if ac.conn != nil {
		select {
		case <-ac.conn.Done():
		default:
			conn, init := ac.conn, ac.init
			m.mu.Unlock()
			return conn, init, nil
		}
	}
	m.mu.Unlock()

	ac.dialMu.Lock()
	defer ac.dialMu.Unlock()

	m.mu.Lock()
	if ac.conn != nil {
		select {
		case <-ac.conn.Done():
		default:
			conn, init := ac.conn, ac.init
			m.mu.Unlock()
			return conn, init, nil
		}
	}
	m.mu.Unlock()

	if err := m.checkVault(ac); err != nil {
		return nil, InitializeResult{}, err
	}

	onNotify := func(c *Conn, method string, params json.RawMessage) {
		m.handleNotify(agentName, c, method, params)
	}
	onRequest := func(rctx context.Context, c *Conn, method string, params json.RawMessage) (any, error) {
		return m.handleRequest(rctx, agentName, method, params)
	}
	onClose := func(c *Conn, err error) {
		m.handleConnClose(agentName, c, err)
	}

	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	conn, err := DialUnix(dialCtx, m.ctx, ac.spec.Socket, onNotify, onRequest, onClose)
	if err != nil {
		return nil, InitializeResult{}, err
	}

	var initRes InitializeResult
	caps := ClientCapabilities{
		FS:       FSCapabilities{ReadTextFile: false, WriteTextFile: false},
		Terminal: false,
		Auth:     AuthCapabilities{Terminal: ac.spec.SignIn == "user"},
	}
	if ac.spec.SignIn == "user" {
		caps.Elicitation = &ElicitationCapabilities{URL: &ElicitationURLCapabilities{}}
	}
	err = conn.Call(dialCtx, "initialize", InitializeParams{
		ProtocolVersion:    ProtocolVersion,
		ClientCapabilities: caps,
		ClientInfo:         Implementation{Name: "loftd", Version: "1.0.0"},
	}, &initRes)
	if err != nil {
		_ = conn.Close()
		return nil, InitializeResult{}, fmt.Errorf("initialize %s: %w", agentName, err)
	}

	m.mu.Lock()
	ac.conn = conn
	ac.init = initRes
	ac.accountManagement = ac.spec.SignIn == "user" && initRes.AgentCapabilities.Meta.LoftboxAccount
	if !ac.accountManagement {
		ac.providerAccount = nil
	}
	m.mu.Unlock()
	return conn, initRes, nil
}

func (m *Manager) handleNotify(agentName string, conn *Conn, method string, params json.RawMessage) {
	if method == accountUpdatedMethod {
		m.handleProviderAccountUpdate(agentName, conn, params)
		return
	}
	if method == "elicitation/complete" {
		m.completeElicitation(agentName, params)
		return
	}
	if method != "session/update" {
		return
	}
	var note SessionUpdateNotification
	if err := json.Unmarshal(params, &note); err != nil {
		return
	}
	now := m.cfg.Clock.Now()

	m.mu.Lock()
	defer m.mu.Unlock()
	key := agentSessKey{agent: agentName, agentSessionID: note.SessionID}
	if pending := m.imports[key]; pending != nil && pending.conn == conn {
		pending.record(note.Update)
		return
	}
	ls := m.byAgentSess[key]
	if ls == nil || ls.loading == conn {
		return
	}
	ls.meta.Updated = now
	if werr := m.cfg.Sessions.AppendUpdate(ls.meta.ID, now, note.Update); werr != nil {
		m.logWrite(ls.meta.ID, "update", werr)
	}
	applyLiveUpdateState(ls, note.Update)
	m.broadcastLocked(ls.meta.ID, wsServerMsg{
		Type:   "update",
		ID:     ls.meta.ID,
		Update: note.Update,
		At:     now.Format(time.RFC3339Nano),
	})
}

func (m *Manager) handleRequest(ctx context.Context, agentName, method string, params json.RawMessage) (any, error) {
	if method == "elicitation/create" {
		return m.createElicitation(ctx, agentName, params)
	}
	if method != "session/request_permission" {
		return nil, &RPCError{Code: -32601, Message: fmt.Sprintf("unsupported client method %q", method)}
	}
	var req RequestPermissionParams
	if err := json.Unmarshal(params, &req); err != nil {
		return nil, &RPCError{Code: -32602, Message: "invalid permission params"}
	}
	reqID, err := randomID(8)
	if err != nil {
		return nil, &RPCError{Code: -32603, Message: err.Error()}
	}

	m.mu.Lock()
	ls := m.byAgentSess[agentSessKey{agent: agentName, agentSessionID: req.SessionID}]
	if ls == nil {
		m.mu.Unlock()
		return RequestPermissionResult{Outcome: PermissionOutcome{Outcome: "cancelled"}}, nil
	}
	pp := &pendingPerm{
		prompt: PermissionPrompt{
			ID:        ls.meta.ID,
			RequestID: reqID,
			Title:     toolCallTitle(req.ToolCall),
			ToolCall:  req.ToolCall,
			Options:   req.Options,
		},
		ch: make(chan PermissionOutcome, 1),
	}
	m.pendingPerms[reqID] = pp
	now := m.cfg.Clock.Now()
	if werr := m.cfg.Sessions.AppendPermission(ls.meta.ID, now, pp.prompt); werr != nil {
		m.logWrite(ls.meta.ID, "permission", werr)
	}
	m.broadcastLocked(ls.meta.ID, wsServerMsg{
		Type:      "permission",
		ID:        ls.meta.ID,
		RequestID: reqID,
		ToolCall:  req.ToolCall,
		Options:   req.Options,
		At:        now.Format(time.RFC3339Nano),
	})
	summary := m.summaryLocked(ls)
	m.broadcastDetachedLocked(ls.meta.ID, wsServerMsg{Type: "session.summary", ID: ls.meta.ID, Summary: &summary})
	m.mu.Unlock()

	select {
	case outcome := <-pp.ch:
		return RequestPermissionResult{Outcome: outcome}, nil
	case <-ctx.Done():
		m.mu.Lock()
		if current := m.pendingPerms[reqID]; current == pp {
			m.resolvePermissionLocked(reqID, pp, PermissionOutcome{Outcome: "cancelled"})
		}
		m.mu.Unlock()
		return RequestPermissionResult{Outcome: PermissionOutcome{Outcome: "cancelled"}}, nil
	}
}

func (m *Manager) handleConnClose(agentName string, conn *Conn, err error) {
	m.cfg.Log.Info("acp connection closed", "agent", agentName, "err", err)
	m.mu.Lock()
	accountChanged := false
	if ac := m.agentConns[agentName]; ac != nil && ac.conn == conn {
		ac.conn = nil
		ac.init = InitializeResult{}
		accountChanged = ac.accountManagement
		ac.providerAccount = nil
	}
	for _, ls := range m.sessions {
		if ls.meta.Agent == agentName {
			if ls.loadedOnConn == conn {
				ls.loadedOnConn = nil
			}
			if ls.loading == conn {
				ls.loading = nil
			}
		}
	}
	for reqID, pp := range m.pendingPerms {
		if ls := m.sessions[pp.prompt.ID]; ls != nil && ls.meta.Agent == agentName {
			m.resolvePermissionLocked(reqID, pp, PermissionOutcome{Outcome: "cancelled"})
		}
	}
	for reqID, pe := range m.elicitations {
		if pe.prompt.Agent == agentName {
			m.dropElicitationLocked(reqID, pe)
		}
	}
	m.mu.Unlock()
	if accountChanged {
		m.broadcastAgents()
	}
}

func (m *Manager) broadcastLocked(sessionID string, msg wsServerMsg) {
	subs := m.subscribers[sessionID]
	for sub := range subs {
		sub.enqueue(msg)
	}
}

func (m *Manager) broadcastDetachedLocked(sessionID string, msg wsServerMsg) {
	for sub := range m.clients {
		if sub.attachedSession != sessionID {
			sub.enqueue(msg)
		}
	}
}

func (m *Manager) broadcastTurnLocked(ls *liveSession, msg wsServerMsg) {
	summary := m.summaryLocked(ls)
	msg.Type = "turn"
	msg.ID = summary.ID
	msg.Summary = &summary
	m.broadcastAllLocked(msg)
}

func (m *Manager) notifyBusyLocked() {
	if m.cfg.OnBusy == nil {
		return
	}
	busy := false
	for _, ls := range m.sessions {
		if ls.busy {
			busy = true
			break
		}
	}
	if busy == m.lastBusy {
		return
	}
	m.lastBusy = busy
	cb := m.cfg.OnBusy
	go cb(busy)
}

func (m *Manager) mcpServers() []McpServer {
	if m.cfg.McpServers == nil {
		return []McpServer{}
	}
	out := make([]McpServer, len(m.cfg.McpServers))
	for i, s := range m.cfg.McpServers {
		if s.Args == nil {
			s.Args = []string{}
		}
		if s.Env == nil {
			s.Env = []EnvVar{}
		}
		out[i] = s
	}
	return out
}

func (m *Manager) touchInput() {
	if m.cfg.OnInput != nil {
		m.cfg.OnInput(m.cfg.Clock.Now())
	}
}

func (p *pendingPerm) resolve(outcome PermissionOutcome) {
	p.once.Do(func() {
		p.ch <- outcome
	})
}

func applyLiveUpdateState(ls *liveSession, raw json.RawMessage) {
	var head struct {
		SessionUpdate string            `json:"sessionUpdate"`
		ConfigOptions []json.RawMessage `json:"configOptions"`
		CurrentModeID string            `json:"currentModeId"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return
	}
	switch head.SessionUpdate {
	case "config_option_update":
		if head.ConfigOptions != nil {
			ls.configOptions = head.ConfigOptions
		}
	case "current_mode_update":
		if head.CurrentModeID != "" && len(ls.modes) > 0 {
			var modes map[string]any
			if err := json.Unmarshal(ls.modes, &modes); err == nil {
				modes["currentModeId"] = head.CurrentModeID
				if encoded, err := json.Marshal(modes); err == nil {
					ls.modes = encoded
				}
			}
		}
	}
}

func deriveTitle(blocks []json.RawMessage) string {
	for _, b := range blocks {
		var item struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(b, &item); err == nil && item.Type == "text" {
			t := strings.Join(strings.Fields(item.Text), " ")
			if t == "" {
				continue
			}
			if utf8.RuneCountInString(t) > 60 {
				runes := []rune(t)
				return string(runes[:60])
			}
			return t
		}
	}
	return ""
}

func randomID(nbytes int) (string, error) {
	b := make([]byte, nbytes)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate id: %w", err)
	}
	return hex.EncodeToString(b), nil
}

func boolPtr(v bool) *bool {
	return &v
}
