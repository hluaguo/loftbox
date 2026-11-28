package vault_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"loftbox/internal/guest/setup"
	"loftbox/internal/guest/vault"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
)

const (
	keyA = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	keyB = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
)

type fakeSystem struct {
	mu      sync.Mutex
	keys    map[string]string
	mapped  map[string]string
	mounted map[string]string
	owners  map[string]string
	closed  []string
}

func newFake() *fakeSystem {
	return &fakeSystem{keys: map[string]string{}, mapped: map[string]string{}, mounted: map[string]string{}, owners: map[string]string{}}
}

func keyString(k secret.Value) string {
	var b bytes.Buffer
	_, _ = k.WriteTo(&b)
	return b.String()
}

func (f *fakeSystem) Format(_ context.Context, container string, key secret.Value) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.keys[container] = keyString(key)
	return nil
}

func (f *fakeSystem) Open(_ context.Context, container, mapper string, key secret.Value) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.keys[container] != keyString(key) {
		return vault.ErrWrongKey
	}
	if _, ok := f.mapped[mapper]; ok {
		return errors.New("mapper exists")
	}
	f.mapped[mapper] = container
	return nil
}

func (f *fakeSystem) Close(_ context.Context, mapper string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.mapped, mapper)
	f.closed = append(f.closed, mapper)
	return nil
}

func (f *fakeSystem) Mappings(agent string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for m := range f.mapped {
		if strings.HasPrefix(m, vault.MapperPrefix(agent)) {
			out = append(out, m)
		}
	}
	return out, nil
}

func (f *fakeSystem) Mkfs(context.Context, string) error { return nil }

func (f *fakeSystem) Mount(mapper, target string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.mapped[mapper]; !ok {
		return errors.New("mapper not open")
	}
	f.mounted[target] = mapper
	return nil
}

func (f *fakeSystem) Unmount(target string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.mounted, target)
	return nil
}

func (f *fakeSystem) Mounted(target string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.mounted[target]
	return ok, nil
}

func (f *fakeSystem) Own(path, user string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.owners[path] = user
	return nil
}

func (f *fakeSystem) view(fn func(f *fakeSystem)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func newHelper(t *testing.T) (*vault.Helper, *fakeSystem, vault.Client) {
	t.Helper()
	dir := t.TempDir()
	agents, err := json.Marshal(setup.RuntimeAgents{Agents: []setup.RuntimeAgent{
		{Name: "claude", SignIn: "user"},
		{Name: "loft", SignIn: "gateway"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "agents.json"), agents, 0o600); err != nil {
		t.Fatal(err)
	}
	paths := vault.Paths{Dir: filepath.Join(dir, "vault"), Mount: filepath.Join(dir, "mnt")}
	for _, d := range []string{paths.Dir, paths.Target("claude")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	fake := newFake()
	h := &vault.Helper{Paths: paths, AgentsFile: filepath.Join(dir, "agents.json"), System: fake}
	sock, err := os.MkdirTemp("", "vault")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sock) })
	ln, err := addr.ListenUnix(t.Context(), filepath.Join(sock, "v.sock"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = h.Serve(t.Context(), c)
			_ = c.Close()
		}
	}()
	return h, fake, vault.Client{Socket: filepath.Join(sock, "v.sock")}
}

func key(t *testing.T, s string) secret.Value {
	t.Helper()
	k, err := vault.ParseKey([]byte(s))
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestCreateUnlockReset(t *testing.T) {
	h, fake, c := newHelper(t)
	ctx := t.Context()
	target := h.Paths.Target("claude")

	if err := c.Do(ctx, vault.OpUnlock, "claude", key(t, keyA)); !errors.Is(err, vault.ErrAbsent) {
		t.Fatalf("unlock before create: %v", err)
	}
	if err := c.Do(ctx, vault.OpCreate, "claude", key(t, keyA)); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(h.Paths.Container("claude"))
	if err != nil || info.Size() != vault.ContainerSize || info.Mode().Perm() != 0o600 {
		t.Fatalf("container %v %v", info, err)
	}
	fake.view(func(f *fakeSystem) {
		if f.mounted[target] == "" || f.owners[target] != "agent-claude" {
			t.Fatalf("after create: mounted=%v owners=%v", f.mounted, f.owners)
		}
	})
	if err := c.Do(ctx, vault.OpCreate, "claude", key(t, keyA)); !errors.Is(err, vault.ErrExists) {
		t.Fatalf("second create: %v", err)
	}

	var first string
	fake.view(func(f *fakeSystem) {
		first = f.mounted[target]
		delete(f.mounted, target)
	})
	if err := c.Do(ctx, vault.OpUnlock, "claude", key(t, keyB)); !errors.Is(err, vault.ErrWrongKey) {
		t.Fatalf("unlock with the wrong key: %v", err)
	}
	if err := c.Do(ctx, vault.OpUnlock, "claude", key(t, keyA)); err != nil {
		t.Fatal(err)
	}
	fake.view(func(f *fakeSystem) {
		if got := f.mounted[target]; got == "" || got == first {
			t.Fatalf("unlock should map a fresh name: %q after %q", got, first)
		}
		if len(f.mapped) != 1 {
			t.Fatalf("stale mappings left open: %v", f.mapped)
		}
	})

	if err := c.Do(ctx, vault.OpReset, "claude", key(t, keyB)); err != nil {
		t.Fatal(err)
	}
	fake.view(func(f *fakeSystem) {
		if f.keys[h.Paths.Container("claude")] != keyB || f.mounted[target] == "" || len(f.mapped) != 1 {
			t.Fatalf("after reset: keys=%v mapped=%v mounted=%v", f.keys, f.mapped, f.mounted)
		}
	})
}

func TestHelperRefusals(t *testing.T) {
	h, _, c := newHelper(t)
	ctx := t.Context()
	for _, tc := range []struct {
		op    vault.Op
		agent string
		key   secret.Value
		want  string
	}{
		{vault.OpCreate, "loft", key(t, keyA), "not on user sign-in"},
		{vault.OpCreate, "codex", key(t, keyA), "unknown agent"},
		{vault.OpCreate, "../etc", key(t, keyA), "invalid agent"},
		{vault.OpCreate, "claude", secret.Value{}, "needs a key"},
		{"wipe", "claude", key(t, keyA), "unknown vault op"},
	} {
		err := c.Do(ctx, tc.op, tc.agent, tc.key)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s %s: %v, want %q", tc.op, tc.agent, err, tc.want)
		}
	}
	if _, err := os.Stat(h.Paths.Container("loft")); err == nil {
		t.Error("a refused create left a container")
	}
}

func TestParseKey(t *testing.T) {
	for _, bad := range []string{"", "short", keyA + "A", strings.Repeat("+", 43), strings.Repeat("A", 42) + "="} {
		if _, err := vault.ParseKey([]byte(bad)); err == nil {
			t.Errorf("ParseKey(%q) accepted", bad)
		}
	}
	if _, err := vault.ParseKey([]byte(keyA)); err != nil {
		t.Error(err)
	}
}

func TestStatus(t *testing.T) {
	dir := t.TempDir()
	p := vault.Paths{Dir: dir, Mount: dir}
	if err := os.MkdirAll(p.Target("claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	if s, err := vault.Status(p, "claude"); err != nil || s != vault.Absent {
		t.Fatalf("status %v %v", s, err)
	}
	if err := os.WriteFile(p.Container("claude"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if s, err := vault.Status(p, "claude"); err != nil || s != vault.Locked {
		t.Fatalf("status %v %v", s, err)
	}
}
