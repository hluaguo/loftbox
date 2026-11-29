package setup_test

import (
	"encoding/json"
	"errors"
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

type owners map[string]string

func (o owners) chown(path, user, group string) error {
	name := strings.TrimSuffix(filepath.Base(path), ".tmp")
	rel := path
	if strings.Contains(path, "/agents/") {
		rel = "agents/" + name
	} else {
		rel = name
	}
	o[rel] = user + ":" + group
	return nil
}

func fixture(t *testing.T, slot int, nicSlot int) setup.Paths {
	t.Helper()
	root := t.TempDir()
	p := setup.Paths{
		Config:      filepath.Join(root, "etc-loft"),
		GuestAgents: filepath.Join(root, "etc-loft-guest", "agents.json"),
		Run:         filepath.Join(root, "run"),
		State:       filepath.Join(root, "state"),
		NetClass:    filepath.Join(root, "net"),
		Hosts:       filepath.Join(root, "hosts"),
		NetworkDir:  filepath.Join(root, "network"),
	}
	for _, d := range []string{p.Config, p.State, filepath.Dir(p.GuestAgents)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		filepath.Join(p.Config, "identity.json"):     `{"tenant":"` + string(alice) + `","email":"a@corp.test","name":"Alice","role":"admin","portal":"http://loft.test","slot":` + string(rune('0'+slot)) + `}`,
		filepath.Join(p.Config, "gateway.env"):       "LOFT_GATEWAY_KEY=gw-key-123\n",
		filepath.Join(p.Config, "loftd.key"):         "loftd-key-456\n",
		filepath.Join(p.Config, "models.json"):       `[{"id":"m-default","api":"openai-completions","baseUrl":"http://gateway.internal/v1"}]`,
		filepath.Join(p.Config, "agents.json"):       `{"defaultAgent":"loft","terminal":{"egressToken":"term-tok-9"},"agents":[{"name":"loft","label":"Loft","signIn":"gateway","signInHosts":[],"egressToken":"loft-tok-1"},{"name":"codex","label":"Codex","signIn":"user","signInHosts":["api.openai.com"],"egressToken":"codex-tok-2"}]}`,
		p.GuestAgents:                                `{"defaultAgent":"loft","agents":{"loft":{"label":"Loft","env":{"EXTRA_GW":"${LOFT_GATEWAY_URL}/v1","EXTRA_KEY":"${LOFT_GATEWAY_KEY}","EXTRA_MODEL":"${LOFT_DEFAULT_MODEL}"}},"codex":{"label":"Codex","env":{"OPENAI_BASE_URL":"${LOFT_GATEWAY_URL}/v1","OPENAI_API_KEY":"${LOFT_GATEWAY_KEY}","CODEX_DISABLE_TELEMETRY":"1","NO_BROWSER":"1"},"userEnv":{"CODEX_CONFIG":"{}","SNEAKY":"${LOFT_GATEWAY_KEY}"}}}}`,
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
	own := owners{}
	if err := setup.Run(p, own.chown); err != nil {
		t.Fatal(err)
	}
	loftEnv := read(t, filepath.Join(p.Run, "agents", "loft.env"))
	for _, want := range []string{
		"LOFT_GATEWAY_URL=http://gateway.internal\n",
		"LOFT_GATEWAY_KEY=gw-key-123\n",
		"LOFT_DEFAULT_MODEL=m-default\n",
		"EXTRA_GW=http://gateway.internal/v1\n",
		"EXTRA_KEY=gw-key-123\n",
		"EXTRA_MODEL=m-default\n",
		"HTTPS_PROXY=http://loft:loft-tok-1@gateway.internal:3128\n",
		"NO_PROXY=localhost,127.0.0.1,gateway.internal\n",
		"LOFT_MODELS_FILE=" + filepath.Join(p.Run, "models.json") + "\n",
		"HOME=" + filepath.Join(p.State, "agents", "loft") + "\n",
	} {
		if !strings.Contains(loftEnv, want) {
			t.Errorf("loft.env missing %q:\n%s", want, loftEnv)
		}
	}
	if strings.Contains(loftEnv, "LOFT_COMPUTER_CUA_URL") {
		t.Fatalf("loft.env kept LOFT_COMPUTER_CUA_URL:\n%s", loftEnv)
	}
	if info, _ := os.Stat(filepath.Join(p.Run, "agents", "loft.env")); info.Mode().Perm() != 0o600 {
		t.Fatalf("loft.env mode %v", info.Mode())
	}

	codexEnv := read(t, filepath.Join(p.Run, "agents", "codex.env"))
	for _, banned := range []string{"LOFT_GATEWAY_URL=", "LOFT_GATEWAY_KEY=", "LOFT_DEFAULT_MODEL=", "OPENAI_BASE_URL=", "OPENAI_API_KEY=", "gw-key-123", "SNEAKY=", "NO_BROWSER=", "CODEX_DISABLE_TELEMETRY="} {
		if strings.Contains(codexEnv, banned) {
			t.Errorf("user sign-in codex.env leaked %q:\n%s", banned, codexEnv)
		}
	}
	for _, want := range []string{"CODEX_CONFIG={}\n", "HTTPS_PROXY=http://codex:codex-tok-2@gateway.internal:3128\n", "HOME=" + filepath.Join(p.Run, "vault", "codex") + "\n"} {
		if !strings.Contains(codexEnv, want) {
			t.Errorf("codex.env missing %q:\n%s", want, codexEnv)
		}
	}

	termEnv := read(t, filepath.Join(p.Run, "terminal.env"))
	for _, want := range []string{"LOFT_GATEWAY_KEY=gw-key-123\n", "HTTP_PROXY=http://terminal:term-tok-9@gateway.internal:3128\n", "HOME=" + filepath.Join(p.State, "terminal") + "\n"} {
		if !strings.Contains(termEnv, want) {
			t.Errorf("terminal.env missing %q:\n%s", want, termEnv)
		}
	}

	rawAgents := read(t, filepath.Join(p.Run, "agents.json"))
	if strings.Contains(rawAgents, "loft-tok-1") || strings.Contains(rawAgents, "term-tok-9") {
		t.Fatalf("runtime agents.json leaked egress tokens: %s", rawAgents)
	}
	var ra setup.RuntimeAgents
	if err := json.Unmarshal([]byte(rawAgents), &ra); err != nil || ra.DefaultAgent != "loft" || len(ra.Agents) != 2 {
		t.Fatalf("runtime agents.json: %s %v", rawAgents, err)
	}
	for _, a := range ra.Agents {
		switch a.Name {
		case "codex":
			if a.AuthSocket != filepath.Join(p.Run, "auth", "codex.sock") || len(a.SignInHosts) != 1 || a.SignInHosts[0] != "api.openai.com" || len(a.VaultID) != 32 {
				t.Errorf("user sign-in runtime agent %+v", a)
			}
		case "loft":
			if a.AuthSocket != "" || a.SignInHosts != nil || a.VaultID != "" {
				t.Errorf("gateway runtime agent %+v", a)
			}
		}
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
	probe := filepath.Join(t.TempDir(), "probe")
	if err := os.Mkdir(probe, 0o770); err != nil {
		t.Fatal(err)
	}
	setgidAllowed := os.Chmod(probe, 0o2770|fs.ModeSetgid) == nil
	if info, err := os.Stat(filepath.Join(p.State, "workspace")); err != nil {
		t.Fatal(err)
	} else if setgidAllowed && info.Mode()&os.ModeSetgid == 0 {
		t.Fatalf("workspace not setgid: %v", info.Mode())
	} else if info.Mode().Perm() != 0o770 {
		t.Fatalf("workspace perm %v, want 0770", info.Mode().Perm())
	}
	want := map[string]string{
		"agents/loft.env":  "agent-loft:agent-loft",
		"agents/codex.env": "agent-codex:agent-codex",
		"agents/loft":      "agent-loft:agent-loft",
		"agents/codex":     "agent-codex:agent-codex",
		"terminal.env":     "loft:loft",
		"terminal":         "loft:loft",
		"sessions":         "loftd:loftd",
		"agents.json":      "root:loftd",
		"loftd.key":        "loftd:loftd",
		"models.json":      "root:loftws",
		"workspace":        "loft:loftws",
		"actions.jsonl":    "loftd:loftd",
		"xauthority":       "computer:computer",
	}
	for name, owner := range want {
		if own[name] != owner {
			t.Errorf("%s owned by %q, want %q", name, own[name], owner)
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
	if err != nil || l.Identity.Tenant != alice || l.Identity.Role != "admin" || l.Identity.Portal != "http://loft.test" || !l.Key.EqualString("loftd-key-456") || l.Agents.DefaultAgent != "loft" || len(l.Agents.Agents) != 2 {
		t.Fatalf("LoadLoftd: %+v %v", l.Identity, err)
	}
}

func TestRunRefusesAnotherSlotsConfig(t *testing.T) {
	p := fixture(t, 2, 5)
	if err := setup.Run(p, owners{}.chown); err == nil || !strings.Contains(err.Error(), "slot 2") {
		t.Fatalf("err %v", err)
	}
	if _, err := os.Stat(filepath.Join(p.Run, "terminal.env")); !os.IsNotExist(err) {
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

func TestUserSignInWithoutUserEnvDropsGatewayEntries(t *testing.T) {
	p := fixture(t, 3, 3)
	guest := `{"defaultAgent":"loft","agents":{"loft":{"label":"Loft","env":{}},"codex":{"label":"Codex","env":{"OPENAI_API_KEY":"${LOFT_GATEWAY_KEY}","CODEX_DISABLE_TELEMETRY":"1"}}}}`
	if err := os.WriteFile(p.GuestAgents, []byte(guest), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := setup.Run(p, owners{}.chown); err != nil {
		t.Fatal(err)
	}
	codexEnv := read(t, filepath.Join(p.Run, "agents", "codex.env"))
	if !strings.Contains(codexEnv, "CODEX_DISABLE_TELEMETRY=1\n") || strings.Contains(codexEnv, "OPENAI_API_KEY=") || strings.Contains(codexEnv, "gw-key-123") {
		t.Fatalf("codex.env:\n%s", codexEnv)
	}
}

func writeFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func vaultFixture(t *testing.T) setup.Paths {
	t.Helper()
	return vaultFixtureWith(t,
		`{"defaultAgent":"kept","terminal":{"egressToken":"term-tok-9"},"agents":[`+
			`{"name":"kept","label":"Kept","signIn":"user","signInHosts":["api.openai.com"],"egressToken":"kept-tok"},`+
			`{"name":"legacy","label":"Legacy","signIn":"gateway","signInHosts":[],"egressToken":"legacy-tok"}]}`,
		`{"defaultAgent":"kept","agents":{"kept":{"label":"Kept","userEnv":{}},"legacy":{"label":"Legacy","env":{"NO_BROWSER":"1"},"userEnv":{}}}}`)
}

func vaultFixtureWith(t *testing.T, tenantAgents, guestAgents string) setup.Paths {
	t.Helper()
	p := fixture(t, 3, 3)
	writeFile(t, filepath.Join(p.Config, "agents.json"), tenantAgents)
	writeFile(t, p.GuestAgents, guestAgents)
	return p
}

func TestRunRemovesVaultsForAgentsOffUserSignIn(t *testing.T) {
	p := vaultFixture(t)
	vaultDir := filepath.Join(p.State, "vault")
	for _, name := range []string{"kept", "gone", "legacy"} {
		writeFile(t, filepath.Join(vaultDir, name+".luks"), "container-"+name)
	}
	if err := setup.Run(p, owners{}.chown); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "kept.luks")); err != nil {
		t.Fatalf("user sign-in vault removed: %v", err)
	}
	for _, name := range []string{"gone", "legacy"} {
		if _, err := os.Stat(filepath.Join(vaultDir, name+".luks")); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("%s.luks still there: %v", name, err)
		}
	}
}

func TestRunKeepsVaultOfUserAgentWithoutPackage(t *testing.T) {
	p := vaultFixtureWith(t,
		`{"defaultAgent":"kept","terminal":{"egressToken":"term-tok-9"},"agents":[`+
			`{"name":"kept","label":"Kept","signIn":"user","signInHosts":["api.openai.com"],"egressToken":"kept-tok"},`+
			`{"name":"pending","label":"Pending","signIn":"user","signInHosts":[],"egressToken":"pending-tok"},`+
			`{"name":"legacy","label":"Legacy","signIn":"gateway","signInHosts":[],"egressToken":"legacy-tok"}]}`,
		`{"defaultAgent":"kept","agents":{"kept":{"label":"Kept","userEnv":{}},"legacy":{"label":"Legacy","env":{"NO_BROWSER":"1"},"userEnv":{}}}}`)
	vaultDir := filepath.Join(p.State, "vault")
	for _, name := range []string{"kept", "pending", "gone", "legacy"} {
		writeFile(t, filepath.Join(vaultDir, name+".luks"), "container-"+name)
	}
	if err := setup.Run(p, owners{}.chown); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"kept", "pending"} {
		if _, err := os.Stat(filepath.Join(vaultDir, name+".luks")); err != nil {
			t.Fatalf("user sign-in container %s removed: %v", name, err)
		}
	}
	for _, name := range []string{"gone", "legacy"} {
		if _, err := os.Stat(filepath.Join(vaultDir, name+".luks")); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("%s.luks still there: %v", name, err)
		}
	}
}

func TestRunKeepsVaultsOnRepeat(t *testing.T) {
	p := vaultFixture(t)
	container := filepath.Join(p.State, "vault", "kept.luks")
	writeFile(t, container, "container-kept")
	for i := 0; i < 2; i++ {
		if err := setup.Run(p, owners{}.chown); err != nil {
			t.Fatalf("run %d: %v", i+1, err)
		}
		if got := read(t, container); got != "container-kept" {
			t.Fatalf("run %d rewrote the vault: %q", i+1, got)
		}
	}
	entries, err := os.ReadDir(filepath.Join(p.State, "vault"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "kept.luks" {
		t.Fatalf("vault dir after two runs: %v", entries)
	}
}

func TestRunLeavesOldPlaintextHomeAlone(t *testing.T) {
	p := vaultFixture(t)
	writeFile(t, filepath.Join(p.State, "vault", "gone.luks"), "container-gone")
	credential := filepath.Join(p.State, "agents", "gone", ".credentials.json")
	writeFile(t, credential, `{"token":"old"}`)
	if err := setup.Run(p, owners{}.chown); err != nil {
		t.Fatal(err)
	}
	if got := read(t, credential); got != `{"token":"old"}` {
		t.Fatalf("plaintext credential changed: %q", got)
	}
	if _, err := os.Stat(filepath.Join(p.State, "vault", "gone.luks")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("gone.luks still there: %v", err)
	}
}

func TestRunLeavesAnExistingVaultTargetAlone(t *testing.T) {
	p := vaultFixture(t)
	if err := setup.Run(p, owners{}.chown); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(p.Run, "vault", "kept")
	if err := os.Chmod(target, 0o750); err != nil {
		t.Fatal(err)
	}
	second := owners{}
	if err := setup.Run(p, second.chown); err != nil {
		t.Fatal(err)
	}
	if got, ok := second["kept"]; ok {
		t.Fatalf("second setup run chowned the vault mount point to %s", got)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o750 {
		t.Fatalf("second setup run rewrote the vault mount point mode to %v", info.Mode().Perm())
	}
}
