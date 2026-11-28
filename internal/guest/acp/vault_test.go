package acp_test

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
	"loftbox/internal/guest/vault"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/secret"
)

const testVaultKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

type fakeVault struct {
	mu    sync.Mutex
	state vault.State
	key   string
	ops   []vault.Op
}

func (f *fakeVault) Status(string) (vault.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.state, nil
}

func (f *fakeVault) Do(_ context.Context, op vault.Op, _ string, key secret.Value) error {
	var b bytes.Buffer
	_, _ = key.WriteTo(&b)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ops = append(f.ops, op)
	switch op {
	case vault.OpUnlock:
		if b.String() != f.key {
			return vault.ErrWrongKey
		}
	case vault.OpCreate, vault.OpReset:
		f.key = b.String()
	}
	f.state = vault.Open
	return nil
}

func newVaultManager(t *testing.T, agents []setup.RuntimeAgent, v acp.VaultControl) *acp.Manager {
	t.Helper()
	dir := t.TempDir()
	sessDir := filepath.Join(dir, "sessions")
	if err := os.MkdirAll(sessDir, 0o700); err != nil {
		t.Fatal(err)
	}
	root, err := confined.Open(sessDir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := acp.NewManager(t.Context(), acp.Config{
		Agents:       agents,
		DefaultAgent: agents[0].Name,
		WorkspaceDir: filepath.Join(dir, "workspace"),
		Sessions:     store,
		Clock:        clock.Real{},
		Vault:        v,
	})
	if err != nil {
		t.Fatal(err)
	}
	return mgr
}

func TestVaultGatesAgentAndUnlocks(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	startFakeAgent(t, sock, true)
	fv := &fakeVault{state: vault.Locked, key: testVaultKey}
	mgr := newVaultManager(t, []setup.RuntimeAgent{{Name: "claude", Label: "Claude Code", SignIn: "user", Socket: sock, VaultID: "v1"}}, fv)
	tab := dialWS(t, startWSServer(t, mgr))
	first := readWS(t, tab)
	agent := first["agents"].([]any)[0].(map[string]any)
	if agent["vault"] != "locked" || agent["vaultId"] != "v1" {
		t.Fatalf("agents frame %v", agent)
	}
	if _, err := mgr.NewSession(t.Context(), "claude", ""); err == nil || !strings.Contains(err.Error(), "is still opening your sign-in") {
		t.Fatalf("session/new with a locked vault: %v", err)
	}

	writeWS(t, tab, map[string]any{"type": "vault.unlock", "agent": "claude", "key": "short"})
	if m := readWS(t, tab); m["type"] != "vault" || m["ok"] != false {
		t.Fatalf("bad key %v", m)
	}
	writeWS(t, tab, map[string]any{"type": "vault.unlock", "agent": "claude", "key": strings.Repeat("B", 43)})
	if m := readWS(t, tab); m["type"] != "vault" || m["ok"] != false || m["code"] != "wrong-key" {
		t.Fatalf("wrong key %v", m)
	}
	writeWS(t, tab, map[string]any{"type": "vault.unlock", "agent": "claude", "key": testVaultKey})
	if m := readWS(t, tab); m["type"] != "vault" || m["ok"] != true {
		t.Fatalf("unlock %v", m)
	}
	m := readWS(t, tab)
	agent = m["agents"].([]any)[0].(map[string]any)
	if m["type"] != "agents" || agent["vault"] != "open" || agent["needsSignIn"] == true {
		t.Fatalf("agents after unlock %v", m)
	}
	if _, err := mgr.NewSession(t.Context(), "claude", ""); err != nil {
		t.Fatal(err)
	}

	writeWS(t, tab, map[string]any{"type": "vault.reset", "agent": "claude", "key": strings.Repeat("C", 43)})
	for {
		m := readWS(t, tab)
		if m["type"] != "agents" {
			continue
		}
		agent := m["agents"].([]any)[0].(map[string]any)
		if agent["needsSignIn"] != true || agent["authMethods"] == nil {
			t.Fatalf("reset should leave the agent connected and needing sign-in: %v", m)
		}
		break
	}
	fv.mu.Lock()
	defer fv.mu.Unlock()
	if want := []vault.Op{vault.OpUnlock, vault.OpUnlock, vault.OpReset}; !slices.Equal(fv.ops, want) {
		t.Fatalf("ops %v, want %v", fv.ops, want)
	}
}

func TestVaultRefusesGatewayAgents(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	startFakeAgent(t, sock, true)
	mgr := newVaultManager(t, []setup.RuntimeAgent{{Name: "loft", Label: "Loft", SignIn: "gateway", Socket: sock}}, &fakeVault{state: vault.Absent})
	tab := dialWS(t, startWSServer(t, mgr))
	if m := readWS(t, tab); m["agents"].([]any)[0].(map[string]any)["vault"] != nil {
		t.Fatalf("gateway agent reported a vault: %v", m)
	}
	writeWS(t, tab, map[string]any{"type": "vault.create", "agent": "loft", "key": testVaultKey})
	if m := readWS(t, tab); m["type"] != "vault" || m["ok"] != false || !strings.Contains(m["message"].(string), "not on user sign-in") {
		t.Fatalf("create on a gateway agent %v", m)
	}
	if _, err := mgr.NewSession(t.Context(), "loft", ""); err != nil {
		t.Fatal(err)
	}
}
