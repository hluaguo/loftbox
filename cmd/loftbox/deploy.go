package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"text/template"
	"time"

	"loftbox/internal/shared/httpx"
)

const (
	nixosAnywhere   = "github:nix-community/nixos-anywhere/bad98b0685cf47eaeadcaf6787da8b51cf025693"
	defaultSource   = "github:hluaguo/loftbox"
	dataDiskLabel   = "loftbox-data"
	remoteSecretDir = "/etc/loftbox/secrets"
)

var flakeTemplate = template.Must(template.New("flake").Parse(`{
  inputs.loftbox.url = {{.Source}};
  inputs.nixpkgs.follows = "loftbox/nixpkgs";

  outputs =
    { loftbox, ... }:
    {
      nixosConfigurations.host = loftbox.inputs.nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          loftbox.nixosModules.host
          loftbox.nixosModules.targets.ssh
{{- range .Agents}}
          loftbox.nixosModules.agents.{{.}}
{{- end}}
{{- range .Modules}}
          ./{{.}}
{{- end}}
          {
            networking.hostName = {{.HostName}};
            services.loftbox = builtins.fromJSON (builtins.readFile ./loftbox.json);
          }
        ];
      };
    };
}
`))

const initTemplate = `# Loftbox deployment. Run "loftbox deploy" next to this file.
# ${VAR} reads from the environment, or from a .env file next to this file.

host: root@203.0.113.10          # an x86_64 machine with KVM, reachable over SSH
domain: loft.example.com          # the portal; workspaces are served at ws.<domain>
email: ops@example.com            # Let's Encrypt contact
disk: /dev/disk/by-id/CHANGE-ME   # the first deploy wipes this disk; ssh <host> ls /dev/disk/by-id

ssh:
  keys: [~/.ssh/id_ed25519.pub]   # public keys, or paths to them
  allow: [198.51.100.0/24]        # who may reach SSH after the install

sign_in:
  google:
    client_id: 1234.apps.googleusercontent.com
    client_secret: ${GOOGLE_CLIENT_SECRET}
    allow_domains: [example.com]

models:
  providers:
    anthropic: ${ANTHROPIC_API_KEY}
  default: [claude-sonnet-4-5]
  budget_usd: 10                  # per person, reset monthly

agents:                            # loft is always available
  claude: { sign_in: user }        # each person signs in with their own subscription
  codex: { sign_in: user }

workspaces:
  max_running: 4
  memory_mib: 6144
  cpus: 2
`

func runInit(_ context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	path := fs.String("f", defaultConfigFile, "config file to write")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if _, err := os.Stat(*path); err == nil {
		return fmt.Errorf("%s already exists", *path)
	}
	if err := os.WriteFile(*path, []byte(initTemplate), 0o644); err != nil {
		return fmt.Errorf("write %s: %w", *path, err)
	}
	fmt.Fprintf(e.stdout, `wrote %s
next:
  1. Edit it: host, domain, disk, sign-in and model providers.
  2. Put the secrets it names in .env (keep that file out of git).
  3. DNS: point <domain> and ws.<domain> at the host.
  4. Your identity provider's redirect URI is https://<domain>/callback.
  5. loftbox deploy
`, *path)
	return nil
}

type deployPlan struct {
	file   string
	reason string
}

func planDeploy(args []string) (deployPlan, error) {
	fs := flag.NewFlagSet("deploy", flag.ContinueOnError)
	file := fs.String("f", defaultConfigFile, "config file")
	force := fs.Bool("force", false, "install over a disk already labelled "+dataDiskLabel)
	reason := fs.String("reason", "", "why the existing "+dataDiskLabel+" disk may be reformatted; required with -force")
	if err := fs.Parse(args); err != nil {
		return deployPlan{}, err
	}
	if len(fs.Args()) != 0 {
		return deployPlan{}, errors.New("usage: loftbox deploy [-f loftbox.yaml] [-force -reason <why>]")
	}
	if !*force && *reason != "" {
		return deployPlan{}, errors.New("-reason only says why -force may reformat a disk; drop it or add -force")
	}
	if *force && strings.TrimSpace(*reason) == "" {
		return deployPlan{}, fmt.Errorf("deploy -force needs -reason: it reformats the disk labelled %s, which destroys every workspace on it. Nothing was done", dataDiskLabel)
	}
	return deployPlan{file: *file, reason: *reason}, nil
}

func fileFlag(cmd string, args []string) (string, error) {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	file := fs.String("f", defaultConfigFile, "config file")
	if err := fs.Parse(args); err != nil {
		return "", err
	}
	if len(fs.Args()) != 0 {
		return "", fmt.Errorf("usage: loftbox %s [-f loftbox.yaml]", cmd)
	}
	return *file, nil
}

func (e *env) source(c deployConfig) string {
	switch {
	case c.Source != "":
		return c.Source
	case e.root != "":
		return "git+file://" + e.root
	}
	return defaultSource
}

func renderDeployment(e *env, c deployConfig, configDir string) (string, error) {
	keys, err := resolveSSHKeys(c.SSH.Keys)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(configDir, ".loftbox", c.Name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("deploy dir: %w", err)
	}
	opts, err := json.MarshalIndent(c.nixOptions(keys), "", "  ")
	if err != nil {
		return "", fmt.Errorf("encode options: %w", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "loftbox.json"), append(opts, '\n'), 0o644); err != nil {
		return "", fmt.Errorf("write loftbox.json: %w", err)
	}
	var modules []string
	for i, m := range c.NixModules {
		src := m
		if !filepath.IsAbs(src) {
			src = filepath.Join(configDir, m)
		}
		raw, err := os.ReadFile(src)
		if err != nil {
			return "", fmt.Errorf("nix_modules: %w", err)
		}
		name := "extra-" + strconv.Itoa(i) + ".nix"
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o644); err != nil {
			return "", fmt.Errorf("write %s: %w", name, err)
		}
		modules = append(modules, name)
	}
	var flake bytes.Buffer
	if err := flakeTemplate.Execute(&flake, map[string]any{
		"Source":   strconv.Quote(e.source(c)),
		"HostName": strconv.Quote("loftbox-" + c.Name),
		"Agents":   c.extraAgents(),
		"Modules":  modules,
	}); err != nil {
		return "", fmt.Errorf("render flake.nix: %w", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "flake.nix"), flake.Bytes(), 0o644); err != nil {
		return "", fmt.Errorf("write flake.nix: %w", err)
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", fmt.Errorf("deploy dir: %w", err)
	}
	return abs, nil
}

type deployRunner interface {
	remote(ctx context.Context, host string, stdin []byte, command ...string) ([]byte, error)
	nixRun(ctx context.Context, args ...string) error
	step(name string)
}

func hasDiskLabel(lsblkOut []byte, target string) bool {
	for _, line := range strings.Split(string(lsblkOut), "\n") {
		if strings.TrimSpace(line) == target {
			return true
		}
	}
	return false
}

func sortedSecrets(secrets map[string]string) []string {
	names := make([]string, 0, len(secrets))
	for name := range secrets {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func uploadSecrets(ctx context.Context, r deployRunner, host string, secrets map[string]string) error {
	for _, name := range sortedSecrets(secrets) {
		path := remoteSecretDir + "/" + name
		cmd := "umask 077 && mkdir -p " + remoteSecretDir + " && cat > " + path + ".tmp && mv " + path + ".tmp " + path
		if _, err := r.remote(ctx, host, []byte(secrets[name]), cmd); err != nil {
			return fmt.Errorf("upload %s: %w", name, err)
		}
	}
	return nil
}

func stageSecrets(secrets map[string]string) (string, error) {
	root, err := os.MkdirTemp("", "loftbox-secrets-")
	if err != nil {
		return "", fmt.Errorf("stage secrets: %w", err)
	}
	dir := filepath.Join(root, strings.TrimPrefix(remoteSecretDir, "/"))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		os.RemoveAll(root)
		return "", fmt.Errorf("stage secrets: %w", err)
	}
	for name, value := range secrets {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0o600); err != nil {
			os.RemoveAll(root)
			return "", fmt.Errorf("stage %s: %w", name, err)
		}
	}
	return root, nil
}

func deployHost(ctx context.Context, r deployRunner, flakeDir, host, forceReason string, secrets map[string]string) error {
	flakeRef := "path:" + flakeDir + "#host"
	if _, err := r.remote(ctx, host, nil, "test", "-d", "/etc/loftbox"); err == nil {
		r.step("upload secrets to " + host)
		if err := uploadSecrets(ctx, r, host, secrets); err != nil {
			return err
		}
		r.step("nixos-rebuild switch on " + host)
		return r.nixRun(ctx, "run", "--inputs-from", "path:"+flakeDir, "nixpkgs#nixos-rebuild", "--", "switch", "--flake", flakeRef, "--target-host", host, "--build-host", host)
	}
	labels, err := r.remote(ctx, host, nil, "lsblk", "-nr", "-o", "LABEL")
	if err != nil {
		return fmt.Errorf("probe disk labels on %s: %w", host, err)
	}
	if hasDiskLabel(labels, dataDiskLabel) {
		if forceReason == "" {
			return fmt.Errorf("refusing first install on %s: existing disk labelled %q would be reformatted (pass -force -reason <why> to overrule this)", host, dataDiskLabel)
		}
		r.step("forcing first install over the disk labelled " + dataDiskLabel + " because " + forceReason)
	}
	staged, err := stageSecrets(secrets)
	if err != nil {
		return err
	}
	defer os.RemoveAll(staged)
	r.step("first install: kexec into the NixOS installer, partition with disko, install")
	return r.nixRun(ctx, "run", nixosAnywhere, "--", "--flake", flakeRef, "--target-host", host, "--extra-files", staged)
}

type originProbe struct {
	url  string
	want []int
}

func deployProbes(domain string) []originProbe {
	return []originProbe{
		{url: "https://" + domain + "/healthz", want: []int{http.StatusOK}},
		{url: "https://ws." + domain + "/_loftbox/enter", want: []int{http.StatusFound}},
	}
}

func originReady(want []int, status int) bool {
	for _, w := range want {
		if w == status {
			return true
		}
	}
	return false
}

func runDeploy(ctx context.Context, e *env, args []string) error {
	plan, err := planDeploy(args)
	if err != nil {
		return err
	}
	c, err := loadDeployConfig(plan.file)
	if err != nil {
		return err
	}
	dir, err := renderDeployment(e, c, filepath.Dir(plan.file))
	if err != nil {
		return err
	}
	e.step("rendered " + dir)
	if err := deployHost(ctx, e, dir, c.Host, plan.reason, c.secrets()); err != nil {
		return err
	}
	e.step("wait for TLS on both origins")
	client := httpx.Client(10 * time.Second)
	for _, probe := range deployProbes(c.Domain) {
		if err := e.waitFor(ctx, 10*time.Minute, func(ctx context.Context) bool {
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, probe.url, nil)
			if err != nil {
				return false
			}
			resp, err := client.Do(req)
			if err != nil {
				return false
			}
			resp.Body.Close()
			return originReady(probe.want, resp.StatusCode)
		}); err != nil {
			return fmt.Errorf("%s did not answer %v over TLS: %w", probe.url, probe.want, err)
		}
		fmt.Fprintf(e.stdout, "%s answers\n", probe.url)
	}
	fmt.Fprintf(e.stdout, "ready: https://%s\n", c.Domain)
	return nil
}

func runRollback(ctx context.Context, e *env, args []string) error {
	file, err := fileFlag("rollback", args)
	if err != nil {
		return err
	}
	c, err := loadDeployConfig(file)
	if err != nil {
		return err
	}
	out, err := e.remote(ctx, c.Host, nil, "/run/current-system/sw/bin/nixos-rebuild", "switch", "--rollback")
	fmt.Fprint(e.stdout, string(out))
	return err
}

func (e *env) remote(ctx context.Context, host string, stdin []byte, command ...string) ([]byte, error) {
	var out bytes.Buffer
	c := e.cmd(ctx, "", "ssh", append([]string{"-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, "--"}, command...)...)
	c.Stdout = &out
	if stdin != nil {
		c.Stdin = bytes.NewReader(stdin)
	}
	if err := c.Run(); err != nil {
		return nil, fmt.Errorf("ssh %s %s: %w", host, strings.Join(command, " "), err)
	}
	return out.Bytes(), nil
}
