package acp

import (
	"context"
	"errors"
	"fmt"
	"time"

	"loftbox/internal/guest/vault"
	"loftbox/internal/shared/secret"
)

type VaultControl interface {
	Status(agent string) (vault.State, error)
	Do(ctx context.Context, op vault.Op, agent string, key secret.Value) error
}

var errVaultLocked = errors.New("is still opening your sign-in. Try again in a moment")

func (m *Manager) vaultState(ac *agentConn) vault.State {
	if ac.spec.VaultID == "" || m.cfg.Vault == nil {
		return ""
	}
	st, err := m.cfg.Vault.Status(ac.spec.Name)
	if err != nil {
		m.cfg.Log.Warn("vault status", "agent", ac.spec.Name, "err", err)
		return vault.Locked
	}
	return st
}

func (m *Manager) checkVault(ac *agentConn) error {
	if st := m.vaultState(ac); st != "" && st != vault.Open {
		return fmt.Errorf("%s %w", ac.spec.Label, errVaultLocked)
	}
	return nil
}

func vaultOp(msgType string) (vault.Op, bool) {
	switch msgType {
	case "vault.create":
		return vault.OpCreate, true
	case "vault.unlock":
		return vault.OpUnlock, true
	case "vault.reset":
		return vault.OpReset, true
	}
	return "", false
}

func vaultCode(err error) string {
	switch {
	case errors.Is(err, vault.ErrWrongKey):
		return "wrong-key"
	case errors.Is(err, vault.ErrExists):
		return "exists"
	case errors.Is(err, vault.ErrAbsent):
		return "absent"
	}
	return ""
}

func (m *Manager) vaultAsync(sub *wsSubscriber, op vault.Op, agentName, rawKey string) {
	settle := func(ok bool, err error) {
		if !ok {
			sub.enqueue(wsServerMsg{Type: "vault", Agent: agentName, OK: boolPtr(false), Code: vaultCode(err), Message: err.Error()})
		}
		agents := m.Agents()
		m.mu.Lock()
		defer m.mu.Unlock()
		if ok {
			m.broadcastAllLocked(wsServerMsg{Type: "vault", Agent: agentName, OK: boolPtr(true)})
		}
		m.broadcastAllLocked(wsServerMsg{Type: "agents", DefaultAgent: m.cfg.DefaultAgent, Agents: agents})
	}
	ac, err := m.userAgent(agentName)
	if err != nil {
		settle(false, err)
		return
	}
	if ac.spec.VaultID == "" || m.cfg.Vault == nil {
		settle(false, fmt.Errorf("agent %q has no vault", agentName))
		return
	}
	key, err := vault.ParseKey([]byte(rawKey))
	if err != nil {
		settle(false, err)
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(m.ctx, 2*time.Minute)
		defer cancel()
		ac.vaultMu.Lock()
		defer ac.vaultMu.Unlock()
		if op == vault.OpUnlock && m.vaultState(ac) == vault.Open {
			settle(true, nil)
			m.refreshCatalogAsync(agentName)
			return
		}
		if op != vault.OpUnlock {
			if err := ac.lockCatalog(ctx); err != nil {
				settle(false, err)
				return
			}
			defer ac.unlockCatalog()
			m.dropConn(ac)
			m.clearNativeCatalog(agentName)
		}
		if err := m.cfg.Vault.Do(ctx, op, agentName, key); err != nil {
			m.cfg.Log.Warn("vault", "op", op, "agent", agentName, "err", err)
			settle(false, err)
			return
		}
		managedAccount := false
		if op != vault.OpUnlock {
			if _, init, err := m.ensureConn(ctx, agentName); err != nil {
				m.cfg.Log.Warn("connect after vault", "agent", agentName, "err", err)
			} else {
				managedAccount = init.AgentCapabilities.Meta.LoftboxAccount
			}
			m.mu.Lock()
			ac.needsSignIn = true
			m.mu.Unlock()
		}
		settle(true, nil)
		if op == vault.OpUnlock {
			m.refreshCatalogAsync(agentName)
		} else if managedAccount {
			m.refreshProviderAccountAsync(agentName)
		}
	}()
}

func (m *Manager) dropConn(ac *agentConn) {
	m.mu.Lock()
	conn := ac.conn
	m.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
		m.handleConnClose(ac.spec.Name, conn, nil)
	}
}
