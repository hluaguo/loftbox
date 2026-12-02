package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sampleConfig = `
host: root@203.0.113.10
domain: loft.example.com
email: ops@example.com
disk: /dev/disk/by-id/nvme-test
ssh:
  keys: ["ssh-ed25519 AAAATEST ops@example.com"]
  allow: [198.51.100.0/24]
sign_in:
  google:
    client_id: cid.apps.googleusercontent.com
    client_secret: ${GOOGLE_CLIENT_SECRET}
    allow_domains: [example.com]
models:
  providers:
    anthropic: ${ANTHROPIC_API_KEY}
  default: [claude-sonnet-4-5]
  budget_usd: 5
agents:
  claude: { sign_in: user }
  codex:
default_agent: claude
workspaces:
  max_running: 3
  memory_mib: 4096
`

func writeConfig(t *testing.T, body, dotenv string) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, defaultConfigFile)
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if dotenv != "" {
		if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(dotenv), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func TestConfigReadsSecretsFromEnvAndDotEnv(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "sk-from-env")
	path := writeConfig(t, sampleConfig, "# comment\nGOOGLE_CLIENT_SECRET=\"from-dotenv\"\nANTHROPIC_API_KEY=sk-from-dotenv\n")
	c, err := loadDeployConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	secrets := c.secrets()
	if secrets["oidc-google"] != "from-dotenv" || secrets["provider-anthropic"] != "sk-from-env" {
		t.Fatalf("secrets %v: the environment wins over .env", secrets)
	}
}

func TestConfigNamesEveryMissingVariable(t *testing.T) {
	path := writeConfig(t, sampleConfig, "")
	_, err := loadDeployConfig(path)
	if err == nil || !strings.Contains(err.Error(), "ANTHROPIC_API_KEY, GOOGLE_CLIENT_SECRET") {
		t.Fatalf("err %v", err)
	}
}

func TestConfigRejectsUnknownFieldsAndBadValues(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_SECRET", "s")
	t.Setenv("ANTHROPIC_API_KEY", "k")
	for _, tc := range []struct{ edit, want string }{
		{"domain: loft.example.com", "domian: x"},
		{"memory_mib: 4096", "memory_mib: 2048"},
		{"claude: { sign_in: user }", "claude: { sign_in: maybe }"},
		{"default_agent: claude", "default_agent: gemini"},
		{"allow_domains: [example.com]", "allow_domains: []"},
	} {
		body := strings.Replace(sampleConfig, tc.edit, tc.want, 1)
		if _, err := loadDeployConfig(writeConfig(t, body, "")); err == nil {
			t.Errorf("accepted %q", tc.want)
		}
	}
}

func TestMissingDefaultConfigSuggestsInit(t *testing.T) {
	_, err := loadDeployConfig(filepath.Join(t.TempDir(), defaultConfigFile))
	if err != errNoConfigFile {
		t.Fatalf("err %v", err)
	}
}

func TestRenderedDeploymentKeepsSecretsOut(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_SECRET", "oidc-secret-value")
	t.Setenv("ANTHROPIC_API_KEY", "sk-secret-value")
	path := writeConfig(t, sampleConfig+"nix_modules: [extra.nix]\n", "")
	if err := os.WriteFile(filepath.Join(filepath.Dir(path), "extra.nix"), []byte("{ }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	c, err := loadDeployConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	e := &env{root: "/src/loftbox", stdout: io.Discard, stderr: io.Discard}
	dir, err := renderDeployment(e, c, filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	flake, _ := os.ReadFile(filepath.Join(dir, "flake.nix"))
	options, _ := os.ReadFile(filepath.Join(dir, "loftbox.json"))
	for _, f := range [][]byte{flake, options} {
		if strings.Contains(string(f), "secret-value") {
			t.Fatalf("a secret reached the rendered Nix:\n%s", f)
		}
	}
	for _, want := range []string{`"git+file:///src/loftbox"`, "nixosModules.agents.claude", "nixosModules.agents.codex", "./extra-0.nix", `"loftbox-prod"`} {
		if !strings.Contains(string(flake), want) {
			t.Fatalf("flake.nix is missing %s:\n%s", want, flake)
		}
	}
	var opts struct {
		PublicURL    string `json:"publicUrl"`
		WorkspaceURL string `json:"workspaceUrl"`
		Capacity     int    `json:"capacity"`
		Gateway      struct {
			Providers []string `json:"providers"`
			Budget    float64  `json:"defaultBudgetUsd"`
		} `json:"gateway"`
		Guest struct {
			MemMiB       int                          `json:"memMiB"`
			DefaultAgent string                       `json:"defaultAgent"`
			Agents       map[string]map[string]string `json:"agents"`
		} `json:"guest"`
		Deploy struct {
			SSHKeys []string `json:"sshKeys"`
		} `json:"deploy"`
	}
	if err := json.Unmarshal(options, &opts); err != nil {
		t.Fatal(err)
	}
	if opts.PublicURL != "https://loft.example.com" || opts.WorkspaceURL != "https://ws.loft.example.com" || opts.Capacity != 3 ||
		opts.Gateway.Providers[0] != "anthropic" || opts.Gateway.Budget != 5 || opts.Guest.MemMiB != 4096 || opts.Guest.DefaultAgent != "claude" ||
		opts.Guest.Agents["claude"]["signIn"] != "user" || opts.Guest.Agents["codex"]["signIn"] != "gateway" || len(opts.Deploy.SSHKeys) != 1 {
		t.Fatalf("loftbox.json %s", options)
	}
}
