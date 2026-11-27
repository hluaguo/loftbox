package setup_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/tenant"
)

var alice = tenant.Derive("https://idp.test", "alice")

type fakeOps struct {
	owners map[string]string
	modes  map[string]fs.FileMode
}

func newFakeOps() *fakeOps {
	return &fakeOps{owners: map[string]string{}, modes: map[string]fs.FileMode{}}
}

func (f *fakeOps) ops() setup.Ops {
	return setup.Ops{
		Chown: func(path, user, group string) error {
			f.owners[strings.TrimSuffix(filepath.Base(path), ".tmp")] = user + ":" + group
			return nil
		},
		Chmod: func(path string, mode fs.FileMode) error {
			f.modes[strings.TrimSuffix(filepath.Base(path), ".tmp")] = mode
			return os.Chmod(path, mode.Perm())
		},
	}
}

func fixture(t *testing.T, slot int, nicSlot int) setup.Paths {
	t.Helper()
	root := t.TempDir()
	p := setup.Paths{Config: filepath.Join(root, "etc-loft"), Run: filepath.Join(root, "run"), State: filepath.Join(root, "state"), NetClass: filepath.Join(root, "net"), Hosts: filepath.Join(root, "hosts"), NetworkDir: filepath.Join(root, "network")}
	for _, d := range []string{p.Config, p.State} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		filepath.Join(p.Config, "identity.json"):     `{"tenant":"` + string(alice) + `","email":"a@corp.test","name":"Alice","slot":` + string(rune('0'+slot)) + `}`,
		filepath.Join(p.Config, "gateway.env"):       "LOFT_GATEWAY_KEY=gw-key-123\n",
		filepath.Join(p.Config, "loftd.key"):         "loftd-key-456\n",
		filepath.Join(p.Config, "models.json"):       `[{"id":"m","api":"openai-completions","baseUrl":"http://gateway.internal/v1"}]`,
		filepath.Join(p.NetClass, "eth0", "address"): "02:00:00:00:00:01\n",
		filepath.Join(p.NetClass, "eth1", "address"): addr.Slot(nicSlot).MAC() + "\n",
		filepath.Join(p.NetClass, "lo", "address"):   "00:00:00:00:00:00\n",
	}
	for path, body := range files {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

func read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestRunWritesGuestRuntime(t *testing.T) {
	p := fixture(t, 3, 3)
	ops := newFakeOps()
	if err := setup.Run(p, ops.ops()); err != nil {
		t.Fatal(err)
	}
	env := read(t, filepath.Join(p.Run, "agent.env"))
	for _, want := range []string{"LOFT_GATEWAY_URL=http://gateway.internal\n", "LOFT_GATEWAY_KEY=gw-key-123\n", "LOFT_COMPUTER_CUA_URL=http://127.0.0.1:8001\n", "HTTPS_PROXY=http://gateway.internal:3128\n", "NO_PROXY=localhost,127.0.0.1,gateway.internal\n", "LOFT_MODELS_FILE=" + filepath.Join(p.Run, "models.json")} {
		if !strings.Contains(env, want) {
			t.Errorf("agent.env missing %q:\n%s", want, env)
		}
	}
	if info, _ := os.Stat(filepath.Join(p.Run, "agent.env")); info.Mode().Perm() != 0o600 {
		t.Fatalf("agent.env mode %v", info.Mode())
	}
	if hosts := read(t, p.Hosts); !strings.Contains(hosts, "10.77.4.1 gateway.internal") {
		t.Fatalf("hosts %s", hosts)
	}
	netw := read(t, filepath.Join(p.NetworkDir, "10-loft-tap.network"))
	if !strings.Contains(netw, "Address=10.77.4.2/24") || !strings.Contains(netw, "Gateway=10.77.4.1") || !strings.Contains(netw, "MACAddress=02:4c:46:00:00:03") {
		t.Fatalf("network file %s", netw)
	}
	if got := read(t, filepath.Join(p.Run, "loftd.key")); got != "loftd-key-456" {
		t.Fatalf("loftd.key %q", got)
	}
	if ops.modes["workspace"] != 0o770|fs.ModeSetgid {
		t.Fatalf("workspace mode %v", ops.modes["workspace"])
	}
	if info, _ := os.Stat(filepath.Join(p.State, "workspace")); info.Mode().Perm() != 0o770 {
		t.Fatalf("workspace perm %v", info.Mode().Perm())
	}
	want := map[string]string{"agent.env": "loft:loft", "loftd.key": "loftd:loftd", "models.json": "root:loft", "workspace": "loft:loftws", "agent": "loft:loft", "actions.jsonl": "loftd:loftd", "xauthority": "computer:computer"}
	for name, owner := range want {
		if ops.owners[name] != owner {
			t.Errorf("%s owned by %q, want %q", name, ops.owners[name], owner)
		}
	}
	host, err := os.Hostname()
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(filepath.Join(p.Run, "xauthority")); err != nil || info.Mode().Perm() != 0o400 || info.Size() != int64(90+len(host)) {
		t.Fatalf("xauthority: %v %v", info, err)
	}
	l, err := setup.LoadLoftd(p.Run)
	if err != nil || l.Identity.Tenant != alice || !l.Key.EqualString("loftd-key-456") {
		t.Fatalf("LoadLoftd: %+v %v", l.Identity, err)
	}
}

func TestRunRefusesAnotherSlotsConfig(t *testing.T) {
	p := fixture(t, 2, 5)
	if err := setup.Run(p, newFakeOps().ops()); err == nil || !strings.Contains(err.Error(), "slot 2") {
		t.Fatalf("err %v", err)
	}
	if _, err := os.Stat(filepath.Join(p.Run, "agent.env")); !os.IsNotExist(err) {
		t.Fatal("wrote runtime files for a mismatched slot")
	}
}

func TestSlotFromNICs(t *testing.T) {
	root := t.TempDir()
	write := func(iface, mac string) {
		if err := os.MkdirAll(filepath.Join(root, iface), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, iface, "address"), []byte(mac+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("eth0", "02:00:00:00:00:01")
	if _, err := setup.SlotFromNICs(root); err == nil {
		t.Fatal("accepted a guest without a slot NIC")
	}
	write("eth1", addr.Slot(12).MAC())
	if s, err := setup.SlotFromNICs(root); err != nil || s != 12 {
		t.Fatalf("%d %v", s, err)
	}
	write("eth2", addr.Slot(13).MAC())
	if _, err := setup.SlotFromNICs(root); err == nil {
		t.Fatal("accepted two slot NICs")
	}
}
