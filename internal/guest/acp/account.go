package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"loftbox/internal/guest/vault"
)

const (
	accountReadMethod    = "_loftbox/account/read"
	accountLogoutMethod  = "_loftbox/account/logout"
	accountCancelMethod  = "_loftbox/account/cancelLogin"
	accountUpdatedMethod = "_loftbox/account/updated"
	accountTimeout       = 20 * time.Second
)

type ProviderUsageWindow struct {
	ID            string   `json:"id"`
	UsedPercent   *float64 `json:"usedPercent"`
	WindowMinutes int      `json:"windowMinutes,omitempty"`
	ResetsAt      string   `json:"resetsAt,omitempty"`
}

type ProviderUsage struct {
	CheckedAt   string                `json:"checkedAt"`
	Windows     []ProviderUsageWindow `json:"windows"`
	Unavailable bool                  `json:"unavailable,omitempty"`
}

type ProviderAccount struct {
	State     string         `json:"state"`
	Provider  string         `json:"provider"`
	Email     string         `json:"email,omitempty"`
	Plan      string         `json:"plan,omitempty"`
	Workspace string         `json:"workspace,omitempty"`
	Usage     *ProviderUsage `json:"usage,omitempty"`
}

func (a *ProviderAccount) estimatedBytes() int {
	size := 96 + len(a.Email) + len(a.Plan) + len(a.Workspace)
	if a.Usage != nil {
		size += 64 + len(a.Usage.CheckedAt)
		for _, window := range a.Usage.Windows {
			size += 96 + len(window.ID) + len(window.ResetsAt)
		}
	}
	return size
}

func boundedAccountText(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	if runes := []rune(value); len(runes) > limit {
		return string(runes[:limit])
	}
	return value
}

func normalizedAccount(account ProviderAccount) ProviderAccount {
	out := ProviderAccount{State: "unknown", Provider: "chatgpt"}
	if account.Provider != "chatgpt" {
		return out
	}
	switch account.State {
	case "signed-out":
		out.State = account.State
	case "signed-in":
		out.State = account.State
		out.Email = boundedAccountText(account.Email, 256)
		out.Plan = boundedAccountText(account.Plan, 80)
		out.Workspace = boundedAccountText(account.Workspace, 160)
		if account.Usage != nil {
			out.Usage = normalizedUsage(*account.Usage)
		}
	}
	return out
}

func normalizedUsage(usage ProviderUsage) *ProviderUsage {
	if _, err := time.Parse(time.RFC3339Nano, usage.CheckedAt); err != nil {
		return nil
	}
	out := &ProviderUsage{CheckedAt: usage.CheckedAt, Windows: []ProviderUsageWindow{}, Unavailable: usage.Unavailable}
	if out.Unavailable {
		return out
	}
	seen := make(map[string]bool)
	for _, window := range usage.Windows {
		if window.ID != "primary" && window.ID != "secondary" && window.ID != "individual" {
			continue
		}
		if seen[window.ID] || window.UsedPercent == nil || *window.UsedPercent < 0 || *window.UsedPercent > 100 {
			continue
		}
		seen[window.ID] = true
		if window.WindowMinutes < 0 || window.WindowMinutes > 525600 {
			window.WindowMinutes = 0
		}
		if _, err := time.Parse(time.RFC3339Nano, window.ResetsAt); err != nil {
			window.ResetsAt = ""
		}
		out.Windows = append(out.Windows, window)
	}
	return out
}

func visibleProviderAccount(ac *agentConn, state vault.State) *ProviderAccount {
	if !ac.accountManagement || (state != "" && state != vault.Open) {
		return nil
	}
	return ac.providerAccount
}

func (m *Manager) broadcastAgents() {
	agents := m.Agents()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
}

func (m *Manager) setProviderAccount(agentName string, conn *Conn, raw ProviderAccount) bool {
	account := normalizedAccount(raw)
	m.mu.Lock()
	ac := m.agentConns[agentName]
	if m.closed || ac == nil || ac.conn != conn || !ac.accountManagement {
		m.mu.Unlock()
		return false
	}
	ac.providerAccount = &account
	switch account.State {
	case "signed-in":
		ac.needsSignIn = false
	case "signed-out":
		ac.needsSignIn = true
	}
	m.mu.Unlock()
	m.broadcastAgents()
	return account.State == "signed-in"
}

func (m *Manager) accountConnection(ctx context.Context, agentName string) (*agentConn, *Conn, error) {
	ac, err := m.userAgent(agentName)
	if err != nil {
		return nil, nil, err
	}
	conn, init, err := m.ensureConn(ctx, agentName)
	if err != nil {
		return nil, nil, err
	}
	if !init.AgentCapabilities.Meta.LoftboxAccount {
		return nil, nil, errors.New("this agent does not offer account management")
	}
	return ac, conn, nil
}

func (m *Manager) readProviderAccount(ctx context.Context, agentName string, refresh bool) (bool, error) {
	ac, conn, err := m.accountConnection(ctx, agentName)
	if err != nil {
		return false, err
	}
	ac.accountMu.Lock()
	defer ac.accountMu.Unlock()
	var account ProviderAccount
	if err := conn.Call(ctx, accountReadMethod, map[string]bool{"refresh": refresh}, &account); err != nil {
		m.setProviderAccount(agentName, conn, ProviderAccount{State: "unknown", Provider: "chatgpt"})
		return false, errors.New("could not check the provider account; try refreshing again")
	}
	return m.setProviderAccount(agentName, conn, account), nil
}

func (m *Manager) verifyProviderAccount(ctx context.Context, agentName string) bool {
	ctx, cancel := context.WithTimeout(ctx, accountTimeout)
	defer cancel()
	ok, err := m.readProviderAccount(ctx, agentName, false)
	return err == nil && ok
}

func (m *Manager) refreshProviderAccountAsync(agentName string) {
	m.mu.Lock()
	ac := m.agentConns[agentName]
	if m.closed || ac == nil || ac.accountChecking {
		m.mu.Unlock()
		return
	}
	ac.accountChecking = true
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.wg.Done()
		defer func() {
			m.mu.Lock()
			ac.accountChecking = false
			m.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(m.ctx, accountTimeout)
		defer cancel()
		if _, err := m.readProviderAccount(ctx, agentName, false); err != nil {
			m.cfg.Log.Warn("agent account unavailable", "agent", agentName)
		}
	}()
}

func (m *Manager) handleProviderAccountUpdate(agentName string, conn *Conn, params json.RawMessage) {
	m.mu.Lock()
	ac := m.agentConns[agentName]
	allowed := ac != nil && ac.conn == conn && ac.accountManagement
	m.mu.Unlock()
	if !allowed {
		return
	}
	var account ProviderAccount
	if err := json.Unmarshal(params, &account); err != nil {
		return
	}
	if account.State == "" {
		m.refreshProviderAccountAsync(agentName)
		return
	}
	m.setProviderAccount(agentName, conn, account)
}

func (m *Manager) logoutProviderAccount(ctx context.Context, agentName string) error {
	ac, conn, err := m.accountConnection(ctx, agentName)
	if err != nil {
		return err
	}
	ac.accountMu.Lock()
	defer ac.accountMu.Unlock()
	if err := ac.lockCatalog(ctx); err != nil {
		return err
	}
	defer ac.unlockCatalog()
	m.mu.Lock()
	for _, session := range m.sessions {
		if session.meta.Agent == agentName && session.busy {
			m.mu.Unlock()
			return errors.New("stop or finish the active tasks before disconnecting this account")
		}
	}
	m.mu.Unlock()
	var account ProviderAccount
	if err := conn.Call(ctx, accountLogoutMethod, struct{}{}, &account); err != nil {
		return errors.New("could not disconnect this account; finish any active tasks and try again")
	}
	if normalizedAccount(account).State != "signed-out" {
		return errors.New("the provider did not confirm sign-out")
	}
	m.dropConn(ac)
	m.mu.Lock()
	ac.providerAccount = &ProviderAccount{State: "signed-out", Provider: "chatgpt"}
	ac.needsSignIn = true
	m.mu.Unlock()
	m.broadcastAgents()
	m.refreshCatalogAsync(agentName)
	return nil
}

func (m *Manager) cancelProviderLogin(ctx context.Context, agentName string) error {
	_, conn, err := m.accountConnection(ctx, agentName)
	if err != nil {
		return err
	}
	if err := conn.Call(ctx, accountCancelMethod, struct{}{}, nil); err != nil {
		return errors.New("could not cancel this sign-in; try again")
	}
	return nil
}

func (m *Manager) providerAccountAction(sub *wsSubscriber, agentName, operation string) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.wg.Done()
		ctx, cancel := context.WithTimeout(m.ctx, accountTimeout)
		defer cancel()
		var err error
		switch operation {
		case "account.refresh":
			_, err = m.readProviderAccount(ctx, agentName, true)
		case "account.logout":
			err = m.logoutProviderAccount(ctx, agentName)
		case "account.cancel":
			err = m.cancelProviderLogin(ctx, agentName)
		default:
			err = fmt.Errorf("unknown account action %q", operation)
		}
		msg := wsServerMsg{Type: "account.result", Agent: agentName, Operation: operation, OK: boolPtr(err == nil)}
		if err != nil {
			message := err.Error()
			if message != "" {
				msg.Message = strings.ToUpper(message[:1]) + message[1:] + "."
			}
		}
		sub.enqueue(msg)
	}()
}
