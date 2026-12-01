package acp_test

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/coder/websocket"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
	"loftbox/internal/guest/vault"
)

func readAccountState(t *testing.T, tab *websocket.Conn, state string) map[string]any {
	t.Helper()
	for range 12 {
		frame := readFrame(t, tab, "agents")
		for _, row := range frame["agents"].([]any) {
			agent := row.(map[string]any)
			account, ok := agent["providerAccount"].(map[string]any)
			if agent["name"] == "codex" && ok && account["state"] == state {
				return agent
			}
		}
	}
	t.Fatalf("no provider account with state %q", state)
	return nil
}

func TestManagedAccountReadsNativeIdentityAndDisconnectsWithoutDeletingHistory(t *testing.T) {
	peer := startFakeAgent(t, filepath.Join(shortSockDir(t), "agent.sock"), true)
	var signed atomic.Bool
	var reads, logouts atomic.Int32
	peer.mu.Lock()
	peer.accountHook = func(method string, params json.RawMessage) (any, *acp.RPCError) {
		switch method {
		case "_loftbox/account/read":
			reads.Add(1)
		case "_loftbox/account/logout":
			logouts.Add(1)
			signed.Store(false)
		}
		if !signed.Load() {
			return map[string]any{"state": "signed-out", "provider": "chatgpt", "email": "old@example.test", "accessToken": "fixture-secret"}, nil
		}
		return map[string]any{
			"state": "signed-in", "provider": "chatgpt", "email": "user@example.test", "plan": "plus", "accessToken": "fixture-secret",
			"usage": map[string]any{"checkedAt": "2026-11-30T01:00:00Z", "windows": []map[string]any{
				{"id": "primary", "usedPercent": 33, "windowMinutes": 300, "resetsAt": "2026-11-30T05:00:00Z"},
				{"id": "secondary", "usedPercent": 1000},
				{"id": "individual"},
			}},
		}, nil
	}
	peer.authHook = func(func(string, any, any) error, func(string, any)) error {
		signed.Store(true)
		return nil
	}
	peer.mu.Unlock()
	mgr, store := newTestManager(t, []setup.RuntimeAgent{{Name: "codex", Label: "Codex", SignIn: "user", Socket: peer.sock}}, nil, nil)
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	readFrame(t, tab, "sessions")
	agent := readAccountState(t, tab, "signed-out")
	if agent["needsSignIn"] != true || agent["accountManagement"] != true {
		t.Fatalf("signed-out agent: %+v", agent)
	}
	data, _ := json.Marshal(agent)
	if strings.Contains(string(data), "fixture-secret") || strings.Contains(string(data), "old@example.test") {
		t.Fatal("signed-out account published credential or stale identity")
	}
	writeWS(t, tab, map[string]any{"type": "authenticate", "agent": "codex", "methodId": "oauth"})
	if auth := readFrame(t, tab, "authenticated"); auth["ok"] != true {
		t.Fatalf("authentication: %+v", auth)
	}
	agent = readAccountState(t, tab, "signed-in")
	account := agent["providerAccount"].(map[string]any)
	if account["email"] != "user@example.test" || account["plan"] != "plus" || len(account["usage"].(map[string]any)["windows"].([]any)) != 1 {
		t.Fatalf("account: %+v", account)
	}
	peer.mu.Lock()
	probed := peer.newParams != nil
	peer.mu.Unlock()
	if probed {
		t.Fatal("managed authentication created a probe session")
	}
	saved, err := mgr.NewSession(t.Context(), "codex", "Saved report")
	if err != nil {
		t.Fatal(err)
	}
	writeWS(t, tab, map[string]any{"type": "account.logout", "agent": "codex"})
	if result := readFrame(t, tab, "account.result"); result["ok"] != true {
		t.Fatalf("logout: %+v", result)
	}
	if logouts.Load() != 1 || reads.Load() < 2 {
		t.Fatalf("provider calls: %d reads, %d logouts", reads.Load(), logouts.Load())
	}
	if log, err := store.Read(saved.Meta.ID); err != nil || log.Meta.Title != "Saved report" {
		t.Fatalf("disconnect lost history: %+v %v", log, err)
	}
	if status := mgr.Agents()[0]; !status.NeedsSignIn || status.ProviderAccount == nil || status.ProviderAccount.State != "signed-out" || status.ProviderAccount.Email != "" {
		t.Fatalf("after disconnect: %+v", status)
	}
}

func TestAccountActionsAreUnavailableForGatewayAndUnmanagedAgents(t *testing.T) {
	peer := startFakeAgent(t, filepath.Join(shortSockDir(t), "agent.sock"), true)
	var calls atomic.Int32
	peer.mu.Lock()
	peer.accountHook = func(string, json.RawMessage) (any, *acp.RPCError) {
		calls.Add(1)
		return nil, nil
	}
	peer.mu.Unlock()
	unmanaged := startFakeAgent(t, filepath.Join(shortSockDir(t), "other.sock"), true)
	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "gateway", Label: "Gateway", SignIn: "gateway", Socket: peer.sock},
		{Name: "other", Label: "Other", SignIn: "user", Socket: unmanaged.sock},
	}, nil, nil)
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	for _, agent := range []string{"gateway", "other"} {
		for _, action := range []string{"account.refresh", "account.logout", "account.cancel"} {
			writeWS(t, tab, map[string]any{"type": action, "agent": agent})
			if result := readFrame(t, tab, "account.result"); result["ok"] != false {
				t.Fatalf("%s %s accepted: %+v", agent, action, result)
			}
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("gateway got %d provider account RPCs", calls.Load())
	}
}

func TestManagedAccountIsReadAutomaticallyAfterVaultCreation(t *testing.T) {
	peer := startFakeAgent(t, filepath.Join(shortSockDir(t), "agent.sock"), true)
	peer.mu.Lock()
	peer.accountHook = func(string, json.RawMessage) (any, *acp.RPCError) {
		return acp.ProviderAccount{State: "signed-out", Provider: "chatgpt"}, nil
	}
	peer.mu.Unlock()
	fv := &fakeVault{state: vault.Absent}
	mgr := newVaultManager(t, []setup.RuntimeAgent{{Name: "codex", Label: "Codex", SignIn: "user", Socket: peer.sock, VaultID: "vault-codex"}}, fv)
	t.Cleanup(func() { _ = mgr.Close() })
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "vault.create", "agent": "codex", "key": testVaultKey})
	if result := readFrame(t, tab, "vault"); result["ok"] != true {
		t.Fatalf("vault create: %+v", result)
	}
	agent := readAccountState(t, tab, "signed-out")
	if agent["vault"] != "open" || agent["accountManagement"] != true {
		t.Fatalf("agent after vault creation: %+v", agent)
	}
}
