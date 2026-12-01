package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"loftbox/internal/guest/pty"
	"loftbox/internal/shared/httpx"
)

var errNotUserSignIn = errors.New("agent is not on user sign-in")

func (m *Manager) userAgent(agentName string) (*agentConn, error) {
	ac, ok := m.agentConns[agentName]
	if !ok {
		return nil, fmt.Errorf("unknown agent %q", agentName)
	}
	if ac.spec.SignIn != "user" {
		return nil, fmt.Errorf("agent %q: %w", agentName, errNotUserSignIn)
	}
	return ac, nil
}

func (m *Manager) ServeAuthTerminal(w http.ResponseWriter, r *http.Request) {
	term, err := m.authTerminal(r.Context(), r.PathValue("agent"), r.URL.Query().Get("method"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	m.touchInput()
	term.ServeWS(w, r)
}

func (m *Manager) authTerminal(ctx context.Context, agentName, methodID string) (*pty.Terminal, error) {
	ac, err := m.userAgent(agentName)
	if err != nil {
		return nil, err
	}
	if ac.spec.AuthSocket == "" {
		return nil, fmt.Errorf("agent %q has no sign-in terminal", agentName)
	}
	_, init, err := m.ensureConn(ctx, agentName)
	if err != nil {
		return nil, err
	}
	var method *AuthMethod
	for i := range init.AuthMethods {
		if init.AuthMethods[i].ID == methodID {
			method = &init.AuthMethods[i]
			break
		}
	}
	if method == nil {
		return nil, fmt.Errorf("agent %q has no auth method %q", agentName, methodID)
	}
	if method.Type != "terminal" {
		return nil, fmt.Errorf("auth method %q of agent %q is not a terminal method", methodID, agentName)
	}
	return &pty.Terminal{
		Socket:  ac.spec.AuthSocket,
		Exec:    &pty.Exec{Args: method.Args, Env: method.Env},
		OnInput: m.cfg.OnInput,
		Clock:   m.cfg.Clock,
		OnExit: func(code int, exited bool) {
			m.finishSignIn(agentName, methodID, exited && code == 0)
		},
	}, nil
}

const authRequiredCode = -32000

const signInProbeTimeout = 60 * time.Second

func authRequired(err error) bool {
	var rpcErr *RPCError
	return errors.As(err, &rpcErr) && rpcErr.Code == authRequiredCode
}

func (m *Manager) turnError(agentName string, err error) string {
	ac := m.agentConns[agentName]
	if ac != nil && ac.spec.SignIn == "user" && authRequired(err) {
		return "Sign in to " + ac.spec.Label + " to continue."
	}
	return err.Error()
}

func (m *Manager) noteSignIn(agentName string, err error) {
	ac := m.agentConns[agentName]
	if ac == nil || ac.spec.SignIn != "user" {
		return
	}
	needs := authRequired(err)
	if !needs && err != nil {
		return
	}
	m.mu.Lock()
	changed := ac.needsSignIn != needs
	ac.needsSignIn = needs
	if needs && ac.accountManagement {
		ac.providerAccount = &ProviderAccount{State: "signed-out", Provider: "chatgpt"}
	}
	m.mu.Unlock()
	if !changed {
		return
	}
	agents := m.Agents()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
}

func (m *Manager) finishSignIn(agentName, methodID string, ok bool) {
	ac := m.agentConns[agentName]
	m.mu.Lock()
	conn := ac.conn
	m.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
		m.handleConnClose(agentName, conn, nil)
	}
	if ok {
		ok = m.verifySignIn(m.ctx, agentName)
	}
	agents := m.Agents()
	m.mu.Lock()
	m.broadcastAllLocked(wsServerMsg{Type: "authenticated", Agent: agentName, MethodID: methodID, OK: boolPtr(ok)})
	m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
	m.mu.Unlock()
	if ok {
		m.refreshCatalogAsync(agentName)
	}
}

func (m *Manager) verifySignIn(ctx context.Context, agentName string) bool {
	ac := m.agentConns[agentName]
	m.mu.Lock()
	managed := ac.accountManagement
	m.mu.Unlock()
	if managed {
		return m.verifyProviderAccount(ctx, agentName)
	}
	err := m.probeAgentSession(ctx, agentName)
	m.mu.Lock()
	ac.needsSignIn = err != nil
	m.mu.Unlock()
	if err != nil {
		m.cfg.Log.Warn("agent cannot start a session after sign-in", "agent", agentName, "err", err)
		return false
	}
	return true
}

func (m *Manager) probeAgentSession(ctx context.Context, agentName string) error {
	probeCtx, cancel := context.WithTimeout(ctx, signInProbeTimeout)
	defer cancel()
	ac := m.agentConns[agentName]
	if err := ac.lockCatalog(probeCtx); err != nil {
		return err
	}
	defer ac.unlockCatalog()
	m.mu.Lock()
	conn := ac.conn
	m.mu.Unlock()
	if conn == nil {
		var err error
		conn, _, err = m.ensureConn(probeCtx, agentName)
		if err != nil {
			return fmt.Errorf("connect %s after sign-in: %w", agentName, err)
		}
	}
	var res NewSessionResult
	if err := conn.Call(probeCtx, "session/new", NewSessionParams{
		Cwd:        m.cfg.WorkspaceDir,
		McpServers: m.mcpServers(),
	}, &res); err != nil {
		return fmt.Errorf("session/new %s: %w", agentName, err)
	}
	if res.SessionID != "" {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.closed {
			return errors.New("acp manager closed")
		}
		if err := m.cfg.Sessions.ignoreNative(nativeTaskID(agentName, res.SessionID)); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) broadcastAllLocked(msg wsServerMsg) {
	for sub := range m.clients {
		sub.enqueue(msg)
	}
}

type ElicitationPrompt struct {
	Agent     string `json:"agent"`
	RequestID string `json:"requestId"`
	Message   string `json:"message"`
	URL       string `json:"url"`
}

type pendingElicitation struct {
	prompt        ElicitationPrompt
	elicitationID string
	answered      bool
	accepted      bool
	ch            chan string
	once          sync.Once
}

func (p *pendingElicitation) resolve(action string) {
	p.once.Do(func() {
		p.ch <- action
	})
}

func allowedSignInURL(raw string, hosts []string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, h := range hosts {
		h = strings.ToLower(h)
		if host == h {
			return true
		}
		if suffix, ok := strings.CutPrefix(h, "*."); ok && strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

func (m *Manager) createElicitation(ctx context.Context, agentName string, params json.RawMessage) (any, error) {
	ac, err := m.userAgent(agentName)
	if err != nil {
		return nil, &RPCError{Code: -32601, Message: "elicitation is only offered to agents on user sign-in"}
	}
	var req CreateElicitationParams
	if err := json.Unmarshal(params, &req); err != nil {
		return nil, &RPCError{Code: -32602, Message: "invalid elicitation params"}
	}
	if req.Mode != "url" {
		return CreateElicitationResult{Action: "decline"}, nil
	}
	if !allowedSignInURL(req.URL, ac.spec.SignInHosts) {
		m.cfg.Log.Warn("declined elicitation outside signInHosts", "agent", agentName)
		return CreateElicitationResult{Action: "decline"}, nil
	}
	reqID, err := randomID(8)
	if err != nil {
		return nil, &RPCError{Code: -32603, Message: err.Error()}
	}
	pe := &pendingElicitation{
		prompt:        ElicitationPrompt{Agent: agentName, RequestID: reqID, Message: req.Message, URL: req.URL},
		elicitationID: req.ElicitationID,
		ch:            make(chan string, 1),
	}
	m.mu.Lock()
	m.elicitations[reqID] = pe
	m.broadcastAllLocked(elicitationMsg(pe.prompt))
	m.mu.Unlock()

	select {
	case action := <-pe.ch:
		m.mu.Lock()
		if action != "accept" || pe.elicitationID == "" {
			m.dropElicitationLocked(reqID, pe)
		}
		m.mu.Unlock()
		return CreateElicitationResult{Action: action}, nil
	case <-ctx.Done():
		m.mu.Lock()
		m.dropElicitationLocked(reqID, pe)
		m.mu.Unlock()
		return CreateElicitationResult{Action: "cancel"}, nil
	}
}

func (m *Manager) ResolveElicitation(requestID, action string) error {
	switch action {
	case "accept", "decline", "cancel":
	default:
		return fmt.Errorf("invalid elicitation action %q", action)
	}
	m.mu.Lock()
	pe, ok := m.elicitations[requestID]
	if ok && pe.answered {
		ok = false
	}
	if ok {
		pe.answered = true
		pe.accepted = action == "accept"
		if pe.accepted {
			msg := elicitationMsg(pe.prompt)
			msg.Accepted = true
			m.broadcastAllLocked(msg)
		}
	}
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("unknown elicitation request %q", requestID)
	}
	pe.resolve(action)
	return nil
}

func (m *Manager) completeElicitation(agentName string, params json.RawMessage) {
	var note CompleteElicitationNotification
	if err := json.Unmarshal(params, &note); err != nil || note.ElicitationID == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for reqID, pe := range m.elicitations {
		if pe.prompt.Agent == agentName && pe.elicitationID == note.ElicitationID {
			m.dropElicitationLocked(reqID, pe)
		}
	}
}

func (m *Manager) dropElicitationLocked(reqID string, pe *pendingElicitation) {
	if m.elicitations[reqID] != pe {
		return
	}
	delete(m.elicitations, reqID)
	pe.resolve("cancel")
	m.broadcastAllLocked(wsServerMsg{Type: "elicitation.done", Agent: pe.prompt.Agent, RequestID: reqID})
}

func (m *Manager) pendingElicitationsLocked() []wsServerMsg {
	out := make([]wsServerMsg, 0, len(m.elicitations))
	for _, pe := range m.elicitations {
		if !pe.answered || pe.accepted {
			msg := elicitationMsg(pe.prompt)
			msg.Accepted = pe.accepted
			out = append(out, msg)
		}
	}
	return out
}

func elicitationMsg(p ElicitationPrompt) wsServerMsg {
	return wsServerMsg{Type: "elicitation", Agent: p.Agent, RequestID: p.RequestID, Message: p.Message, URL: p.URL}
}

func (m *Manager) clearSignInElicitationsLocked(agentName string) {
	for requestID, pe := range m.elicitations {
		if pe.prompt.Agent == agentName {
			m.dropElicitationLocked(requestID, pe)
		}
	}
}

func (m *Manager) authenticateAsync(sub *wsSubscriber, agentName, methodID string) {
	if agentName == "" {
		agentName = m.cfg.DefaultAgent
	}
	go func() {
		method, err := m.Authenticate(m.ctx, agentName, methodID)
		if err != nil {
			m.mu.Lock()
			if method != "" {
				m.clearSignInElicitationsLocked(agentName)
				for client := range m.clients {
					if client != sub {
						client.enqueue(wsServerMsg{Type: "authenticated", Agent: agentName, MethodID: method, OK: boolPtr(false)})
					}
				}
			}
			sub.enqueue(wsServerMsg{Type: "error", Agent: agentName, Operation: "authenticate", Message: err.Error()})
			m.mu.Unlock()
			return
		}
		ok := m.verifySignIn(m.ctx, agentName)
		agents := m.Agents()
		m.mu.Lock()
		m.clearSignInElicitationsLocked(agentName)
		m.broadcastAllLocked(wsServerMsg{Type: "authenticated", Agent: agentName, MethodID: method, OK: boolPtr(ok)})
		m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
		m.mu.Unlock()
		if ok {
			m.refreshCatalogAsync(agentName)
		}
	}()
}
