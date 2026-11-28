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
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"text/template"
	"time"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

const nixosAnywhere = "github:nix-community/nixos-anywhere/bad98b0685cf47eaeadcaf6787da8b51cf025693"

type deployment struct {
	Name       string   `json:"name"`
	Target     string   `json:"target"`
	Host       string   `json:"host"`
	Domain     string   `json:"domain"`
	Disk       string   `json:"disk"`
	SSHAllow   []string `json:"sshAllowFrom"`
	HostMemMiB int      `json:"hostMemMiB"`
}

var (
	namePattern   = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)
	secretPattern = regexp.MustCompile(`^(oidc|provider)-[a-z0-9][a-z0-9-]{0,62}$`)
	domainPattern = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$`)
	hostPattern   = regexp.MustCompile(`^[a-z_][a-z0-9_-]*@[A-Za-z0-9.:-]+$`)
)

func (e *env) deployDir(name string) string { return filepath.Join(e.root, "deploy", name) }

func loadDeployment(e *env, name string) (deployment, error) {
	if err := e.needRoot(); err != nil {
		return deployment{}, err
	}
	raw, err := os.ReadFile(filepath.Join(e.deployDir(name), "deploy.json"))
	if err != nil {
		return deployment{}, fmt.Errorf("deployment %s: %w (run loftdev init first)", name, err)
	}
	var d deployment
	if err := json.Unmarshal(raw, &d); err != nil {
		return deployment{}, fmt.Errorf("deploy.json: %w", err)
	}
	if d.Target != "ssh" || !hostPattern.MatchString(d.Host) {
		return deployment{}, fmt.Errorf("deploy.json: target %q host %q is not a supported SSH deployment", d.Target, d.Host)
	}
	return d, nil
}

func (e *env) remote(ctx context.Context, host string, stdin []byte, command ...string) ([]byte, error) {
	var out bytes.Buffer
	c := e.cmd(ctx, e.root, "ssh", append([]string{"-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, "--"}, command...)...)
	c.Stdout = &out
	if stdin != nil {
		c.Stdin = bytes.NewReader(stdin)
	}
	if err := c.Run(); err != nil {
		return nil, fmt.Errorf("ssh %s %s: %w", host, strings.Join(command, " "), err)
	}
	return out.Bytes(), nil
}

var flakeTemplate = template.Must(template.New("flake").Parse(`{
  inputs.loftbox.url = "path:../..";

  outputs =
    { loftbox, ... }:
    {
      nixosConfigurations.host = loftbox.inputs.nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          loftbox.nixosModules.host
          loftbox.nixosModules.targets.ssh
          ./host.nix
        ];
      };
    };
}
`))

var hostTemplate = template.Must(template.New("host").Parse(`{ ... }:
{
  networking.hostName = "loftbox-{{.Name}}";

  services.loftbox = {
    enable = true;
    publicUrl = "https://{{.Domain}}";
    workspaceUrl = "https://ws.{{.Domain}}";
    tls.acme.email = "{{.Email}}";
    hostMemMiB = {{.HostMemMiB}};

    oidc.providers.google = {
      preset = "google";
      clientId = "{{.ClientID}}";
      allowDomains = [ "{{.Domain}}" ];
      admins = [ "{{.Email}}" ];
    };

    deploy = {
      disk = "{{.Disk}}";
      sshKeys = [ {{.SSHKey}} ];
      sshAllowFrom = [ {{range .SSHAllow}}"{{.}}" {{end}}];
    };
  };
}
`))

func runInit(ctx context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	host := fs.String("ssh", "", "root@address of an x86_64 machine with KVM")
	domain := fs.String("domain", "", "portal domain; the workspace origin is ws.<domain>")
	name := fs.String("name", "prod", "deployment name")
	disk := fs.String("disk", "", "/dev/disk/by-id/... to install onto (listed by init when omitted)")
	email := fs.String("email", "", "ACME and first admin email")
	clientID := fs.String("google-client-id", "", "Google OAuth client id")
	key := fs.String("key", filepath.Join(os.Getenv("HOME"), ".ssh", "id_ed25519.pub"), "operator SSH public key")
	var allow stringList
	fs.Var(&allow, "ssh-allow", "CIDR allowed to reach SSH after install (repeatable)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	switch {
	case !hostPattern.MatchString(*host):
		return errors.New("-ssh root@address of the target machine is required")
	case !domainPattern.MatchString(*domain):
		return errors.New("-domain must be a DNS name such as loft.example.com")
	case !namePattern.MatchString(*name):
		return errors.New("-name must be lowercase letters, digits and dashes")
	case *email == "" || *clientID == "":
		return errors.New("-email and -google-client-id are required")
	case len(allow) == 0:
		return errors.New("-ssh-allow <your CIDR> is required, or later deploys lock you out")
	}
	pub, err := os.ReadFile(*key)
	if err != nil {
		return fmt.Errorf("ssh key: %w", err)
	}
	e.step("preflight " + *host)
	if _, err := e.remote(ctx, *host, nil, "test", "-c", "/dev/kvm"); err != nil {
		return fmt.Errorf("%s has no /dev/kvm: %w", *host, err)
	}
	mem, err := e.remote(ctx, *host, nil, "awk", "/MemTotal/ {print int($2/1024)}", "/proc/meminfo")
	if err != nil {
		return err
	}
	memMiB, err := strconv.Atoi(strings.TrimSpace(string(mem)))
	if err != nil {
		return fmt.Errorf("host memory %q: %w", mem, err)
	}
	if *disk == "" {
		ids, err := e.remote(ctx, *host, nil, "ls", "/dev/disk/by-id")
		if err != nil {
			return err
		}
		return fmt.Errorf("choose the install disk with -disk; %s has:\n%s", *host, ids)
	}
	dir := e.deployDir(*name)
	if _, err := os.Stat(dir); err == nil {
		return fmt.Errorf("%s already exists", dir)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("deploy dir: %w", err)
	}
	d := deployment{Name: *name, Target: "ssh", Host: *host, Domain: *domain, Disk: *disk, SSHAllow: allow, HostMemMiB: memMiB}
	raw, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return fmt.Errorf("deploy.json: %w", err)
	}
	files := map[string]func(*bytes.Buffer) error{
		"deploy.json": func(b *bytes.Buffer) error { _, err := b.Write(append(raw, '\n')); return err },
		"flake.nix":   func(b *bytes.Buffer) error { return flakeTemplate.Execute(b, nil) },
		"host.nix": func(b *bytes.Buffer) error {
			return hostTemplate.Execute(b, map[string]any{
				"Name": *name, "Domain": *domain, "Email": *email, "ClientID": *clientID, "HostMemMiB": memMiB,
				"Disk": *disk, "SSHKey": strconv.Quote(strings.TrimSpace(string(pub))), "SSHAllow": []string(allow),
			})
		},
	}
	for file, render := range files {
		var b bytes.Buffer
		if err := render(&b); err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		if err := os.WriteFile(filepath.Join(dir, file), b.Bytes(), 0o644); err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
	}
	fmt.Fprintf(e.stdout, `wrote %s
next:
  1. DNS: point %s and ws.%s at the host.
  2. Google Cloud console > APIs & Services > Credentials > OAuth client (Web):
     authorized redirect URI https://%s/callback
  3. loftdev secrets set oidc-google -name %s   (client secret on stdin)
     loftdev secrets set provider-<name> -name %s for each gateway provider
  4. loftdev deploy -name %s
`, dir, *domain, *domain, *domain, *name, *name, *name)
	return nil
}

type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }

func (s *stringList) Set(v string) error {
	*s = append(*s, v)
	return nil
}

func nameFlag(cmd string, args []string) (string, []string, error) {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	name := fs.String("name", "prod", "deployment name")
	if err := fs.Parse(args); err != nil {
		return "", nil, err
	}
	if !namePattern.MatchString(*name) {
		return "", nil, errors.New("-name must be lowercase letters, digits and dashes")
	}
	return *name, fs.Args(), nil
}

const dataDiskLabel = "loftbox-data"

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

func deployHost(ctx context.Context, r deployRunner, root, flakeRef, host, forceReason string) error {
	if _, err := r.remote(ctx, host, nil, "test", "-d", "/etc/loftbox"); err == nil {
		r.step("nixos-rebuild switch on " + host)
		return r.nixRun(ctx, "run", "--inputs-from", root, "nixpkgs#nixos-rebuild", "--", "switch", "--flake", flakeRef, "--target-host", host, "--build-host", host)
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
	r.step("first install: kexec into the NixOS installer, partition with disko, install")
	return r.nixRun(ctx, "run", nixosAnywhere, "--", "--flake", flakeRef, "--target-host", host)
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

type deployPlan struct {
	name   string
	reason string
}

func planDeploy(args []string) (deployPlan, error) {
	fs := flag.NewFlagSet("deploy", flag.ContinueOnError)
	name := fs.String("name", "prod", "deployment name")
	force := fs.Bool("force", false, "install over a disk already labelled "+dataDiskLabel)
	reason := fs.String("reason", "", "why the existing "+dataDiskLabel+" disk may be reformatted; required with -force and printed before the install")
	if err := fs.Parse(args); err != nil {
		return deployPlan{}, err
	}
	if len(fs.Args()) != 0 {
		return deployPlan{}, errors.New("usage: loftdev deploy [-name prod] [-force -reason <why>]")
	}
	if !namePattern.MatchString(*name) {
		return deployPlan{}, errors.New("-name must be lowercase letters, digits and dashes")
	}
	if !*force && *reason != "" {
		return deployPlan{}, errors.New("-reason only says why -force may reformat a disk; drop it or add -force")
	}
	if *force && strings.TrimSpace(*reason) == "" {
		return deployPlan{}, fmt.Errorf("deploy -force needs -reason: it reformats the disk labelled %s, which destroys every tenant volume on it, so the run has to print why. Nothing was done", dataDiskLabel)
	}
	return deployPlan{name: *name, reason: *reason}, nil
}

func runDeploy(ctx context.Context, e *env, args []string) error {
	plan, err := planDeploy(args)
	if err != nil {
		return err
	}
	d, err := loadDeployment(e, plan.name)
	if err != nil {
		return err
	}
	flakeRef := e.deployDir(plan.name) + "#host"
	if err := deployHost(ctx, e, e.root, flakeRef, d.Host, plan.reason); err != nil {
		return err
	}
	e.step("wait for TLS on both origins")
	client := httpx.Client(10 * time.Second)
	for _, probe := range deployProbes(d.Domain) {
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
	return nil
}

func runRollback(ctx context.Context, e *env, args []string) error {
	name, rest, err := nameFlag("rollback", args)
	if err != nil {
		return err
	}
	if len(rest) != 0 {
		return errors.New("usage: loftdev rollback [-name prod]")
	}
	d, err := loadDeployment(e, name)
	if err != nil {
		return err
	}
	out, err := e.remote(ctx, d.Host, nil, "/run/current-system/sw/bin/nixos-rebuild", "switch", "--rollback")
	fmt.Fprint(e.stdout, string(out))
	return err
}

func runSecrets(ctx context.Context, e *env, args []string) error {
	if len(args) < 2 || args[0] != "set" {
		return errors.New("usage: loftdev secrets set <oidc-NAME|provider-NAME> [-name prod]  (value on stdin)")
	}
	secretName := args[1]
	if !secretPattern.MatchString(secretName) {
		return fmt.Errorf("secret %q must be oidc-<provider> or provider-<name>", secretName)
	}
	name, rest, err := nameFlag("secrets set", args[2:])
	if err != nil {
		return err
	}
	if len(rest) != 0 {
		return errors.New("usage: loftdev secrets set <name> [-name prod]")
	}
	d, err := loadDeployment(e, name)
	if err != nil {
		return err
	}
	if info, err := os.Stdin.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
		fmt.Fprintf(e.stderr, "paste the value of %s, then press Ctrl-D:\n", secretName)
	}
	value, err := secret.Read(os.Stdin, 64<<10)
	if err != nil {
		return err
	}
	if value.IsZero() {
		return errors.New("empty secret")
	}
	var body bytes.Buffer
	if _, err := value.WriteTo(&body); err != nil {
		return err
	}
	path := "/etc/loftbox/secrets/" + secretName
	c := exec.CommandContext(ctx, "ssh", "-o", "BatchMode=yes", d.Host, "--", "umask 077 && mkdir -p /etc/loftbox/secrets && cat > "+path+".tmp && mv "+path+".tmp "+path)
	c.Stdin = &body
	c.Stdout, c.Stderr = e.stdout, e.stderr
	if err := c.Run(); err != nil {
		return fmt.Errorf("write %s on %s: %w", path, d.Host, err)
	}
	fmt.Fprintf(e.stdout, "stored %s on %s\n", secretName, d.Host)
	return nil
}
