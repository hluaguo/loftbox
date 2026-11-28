package acp

import (
	"context"
	"errors"
	"fmt"
	"net/http"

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

func (m *Manager) finishSignIn(agentName, methodID string, ok bool) {
	ac := m.agentConns[agentName]
	m.mu.Lock()
	conn := ac.conn
	m.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
		m.handleConnClose(agentName, conn, nil)
	}
	agents := m.Agents()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.broadcastAllLocked(wsServerMsg{Type: "authenticated", Agent: agentName, MethodID: methodID, OK: boolPtr(ok)})
	m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
}

func (m *Manager) broadcastAllLocked(msg wsServerMsg) {
	for sub := range m.clients {
		sub.enqueue(msg)
	}
}
