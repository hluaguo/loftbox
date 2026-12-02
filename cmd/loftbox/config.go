package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"go.yaml.in/yaml/v3"
)

const defaultConfigFile = "loftbox.yaml"

type deployConfig struct {
	Name         string                  `yaml:"name"`
	Source       string                  `yaml:"source"`
	Host         string                  `yaml:"host"`
	Domain       string                  `yaml:"domain"`
	Email        string                  `yaml:"email"`
	Disk         string                  `yaml:"disk"`
	SSH          sshConfig               `yaml:"ssh"`
	SignIn       map[string]signInConfig `yaml:"sign_in"`
	Models       modelsConfig            `yaml:"models"`
	Agents       map[string]*agentConfig `yaml:"agents"`
	DefaultAgent string                  `yaml:"default_agent"`
	Workspaces   workspacesConfig        `yaml:"workspaces"`
	Egress       egressConfig            `yaml:"egress"`
	NixModules   []string                `yaml:"nix_modules"`
}

type sshConfig struct {
	Keys  []string `yaml:"keys"`
	Allow []string `yaml:"allow"`
}

type signInConfig struct {
	Preset       string   `yaml:"preset"`
	Issuer       string   `yaml:"issuer"`
	TenantID     string   `yaml:"tenant_id"`
	ClientID     string   `yaml:"client_id"`
	ClientSecret string   `yaml:"client_secret"`
	AllowDomains []string `yaml:"allow_domains"`
	AllowEmails  []string `yaml:"allow_emails"`
	DenyEmails   []string `yaml:"deny_emails"`
	AllowGroups  []string `yaml:"allow_groups"`
	GroupsClaim  string   `yaml:"groups_claim"`
}

type modelsConfig struct {
	Providers   map[string]string `yaml:"providers"`
	Default     []string          `yaml:"default"`
	BudgetUSD   *float64          `yaml:"budget_usd"`
	BudgetReset string            `yaml:"budget_reset"`
}

type agentConfig struct {
	SignIn string `yaml:"sign_in"`
}

type workspacesConfig struct {
	MaxRunning  int    `yaml:"max_running"`
	MemoryMiB   int    `yaml:"memory_mib"`
	CPUs        int    `yaml:"cpus"`
	DiskMiB     int    `yaml:"disk_mib"`
	IdleTimeout string `yaml:"idle_timeout"`
}

type egressConfig struct {
	Mode  string       `yaml:"mode"`
	Rules []egressRule `yaml:"rules"`
}

type egressRule struct {
	Host   string `yaml:"host" json:"host"`
	Action string `yaml:"action" json:"action"`
	Agent  string `yaml:"agent,omitempty" json:"agent,omitempty"`
}

var (
	namePattern     = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)
	domainPattern   = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$`)
	hostPattern     = regexp.MustCompile(`^[a-z_][a-z0-9_-]*@[A-Za-z0-9.:-]+$`)
	secretName      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	interpolation   = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}`)
	knownAgents     = []string{"loft", "claude", "codex"}
	knownPresets    = []string{"google", "microsoft", "generic", "dex"}
	errNoConfigFile = errors.New("no loftbox.yaml here: run `loftbox init` to write one")
)

func loadDeployConfig(path string) (deployConfig, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && filepath.Base(path) == defaultConfigFile {
		return deployConfig{}, errNoConfigFile
	}
	if err != nil {
		return deployConfig{}, fmt.Errorf("read %s: %w", path, err)
	}
	vars, err := readDotEnv(filepath.Join(filepath.Dir(path), ".env"))
	if err != nil {
		return deployConfig{}, err
	}
	expanded, err := interpolate(raw, func(name string) (string, bool) {
		if v, ok := os.LookupEnv(name); ok {
			return v, true
		}
		v, ok := vars[name]
		return v, ok
	})
	if err != nil {
		return deployConfig{}, fmt.Errorf("%s: %w", path, err)
	}
	var c deployConfig
	dec := yaml.NewDecoder(bytes.NewReader(expanded))
	dec.KnownFields(true)
	if err := dec.Decode(&c); err != nil {
		return deployConfig{}, fmt.Errorf("%s: %w", path, err)
	}
	if err := c.normalize(); err != nil {
		return deployConfig{}, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

func interpolate(raw []byte, lookup func(string) (string, bool)) ([]byte, error) {
	var missing []string
	out := interpolation.ReplaceAllFunc(raw, func(m []byte) []byte {
		name := string(interpolation.FindSubmatch(m)[1])
		v, ok := lookup(name)
		if !ok {
			missing = append(missing, name)
			return m
		}
		return []byte(v)
	})
	if len(missing) > 0 {
		slices.Sort(missing)
		return nil, fmt.Errorf("set %s in the environment or in .env next to the config", strings.Join(slices.Compact(missing), ", "))
	}
	return out, nil
}

func readDotEnv(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]string{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		if !ok {
			return nil, fmt.Errorf("%s:%d: expected KEY=value", path, n)
		}
		value = strings.TrimSpace(value)
		if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
			value = value[1 : len(value)-1]
		}
		out[strings.TrimSpace(key)] = value
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	return out, nil
}

func (c *deployConfig) normalize() error {
	var errs []error
	fail := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }
	if c.Name == "" {
		c.Name = "prod"
	}
	if !namePattern.MatchString(c.Name) {
		fail("name %q: use lowercase letters, digits and dashes", c.Name)
	}
	if !hostPattern.MatchString(c.Host) {
		fail("host %q: use user@address, e.g. root@203.0.113.10", c.Host)
	}
	if !domainPattern.MatchString(c.Domain) {
		fail("domain %q: use a DNS name such as loft.example.com (the workspace is served at ws.<domain>)", c.Domain)
	}
	if c.Email == "" {
		fail("email is required for Let's Encrypt")
	}
	if !strings.HasPrefix(c.Disk, "/dev/disk/by-id/") {
		fail("disk %q: name the install disk by id, e.g. /dev/disk/by-id/nvme-...; `ssh %s ls /dev/disk/by-id` lists them", c.Disk, c.Host)
	}
	if len(c.SSH.Keys) == 0 {
		c.SSH.Keys = []string{"~/.ssh/id_ed25519.pub"}
	}
	if len(c.SSH.Allow) == 0 {
		fail("ssh.allow: list the CIDRs you deploy from, or later deploys lock you out")
	}
	if len(c.SignIn) == 0 {
		fail("sign_in: configure at least one identity provider")
	}
	for name, p := range c.SignIn {
		if !secretName.MatchString(name) {
			fail("sign_in.%s: use lowercase letters, digits and dashes", name)
		}
		if p.Preset == "" {
			p.Preset = "generic"
			if slices.Contains(knownPresets, name) {
				p.Preset = name
			}
		}
		switch {
		case !slices.Contains(knownPresets, p.Preset):
			fail("sign_in.%s.preset %q: choose %s", name, p.Preset, strings.Join(knownPresets, ", "))
		case p.ClientID == "":
			fail("sign_in.%s.client_id is required", name)
		case p.ClientSecret == "":
			fail("sign_in.%s.client_secret is required (use ${VAR} to read it from the environment)", name)
		case p.Preset == "microsoft" && p.TenantID == "":
			fail("sign_in.%s.tenant_id is required for microsoft", name)
		case (p.Preset == "generic" || p.Preset == "dex") && p.Issuer == "":
			fail("sign_in.%s.issuer is required for %s", name, p.Preset)
		case len(p.AllowDomains)+len(p.AllowEmails)+len(p.AllowGroups) == 0:
			fail("sign_in.%s: set allow_domains, allow_emails or allow_groups, or nobody can sign in", name)
		}
		c.SignIn[name] = p
	}
	for name, key := range c.Models.Providers {
		if !secretName.MatchString(name) {
			fail("models.providers.%s: use the pi-ai provider name, e.g. anthropic or openai", name)
		}
		if key == "" {
			fail("models.providers.%s: the API key is empty", name)
		}
	}
	if c.Models.BudgetReset == "" {
		c.Models.BudgetReset = "monthly"
	}
	if !slices.Contains([]string{"daily", "weekly", "monthly", "never"}, c.Models.BudgetReset) {
		fail("models.budget_reset %q: choose daily, weekly, monthly or never", c.Models.BudgetReset)
	}
	if c.Agents == nil {
		c.Agents = map[string]*agentConfig{}
	}
	for name, a := range c.Agents {
		if !slices.Contains(knownAgents, name) {
			fail("agents.%s: known agents are %s", name, strings.Join(knownAgents, ", "))
		}
		if a == nil {
			a = &agentConfig{}
			c.Agents[name] = a
		}
		if a.SignIn == "" {
			a.SignIn = "gateway"
		}
		if a.SignIn != "gateway" && a.SignIn != "user" {
			fail("agents.%s.sign_in %q: choose gateway (your model keys) or user (each person's own subscription)", name, a.SignIn)
		}
	}
	if c.DefaultAgent == "" {
		c.DefaultAgent = "loft"
	}
	if _, ok := c.Agents[c.DefaultAgent]; !ok && c.DefaultAgent != "loft" {
		fail("default_agent %q is not listed under agents", c.DefaultAgent)
	}
	for _, m := range c.NixModules {
		if !strings.HasSuffix(m, ".nix") {
			fail("nix_modules: %q is not a .nix file", m)
		}
	}
	if c.Workspaces.MemoryMiB == 2048 {
		fail("workspaces.memory_mib must not be exactly 2048 (QEMU's microvm machine hangs); use 2047 or 3072")
	}
	if c.Egress.Mode != "" && c.Egress.Mode != "denylist" && c.Egress.Mode != "allowlist" {
		fail("egress.mode %q: choose denylist or allowlist", c.Egress.Mode)
	}
	return errors.Join(errs...)
}

func (c deployConfig) extraAgents() []string {
	var out []string
	for _, name := range knownAgents {
		if _, ok := c.Agents[name]; ok && name != "loft" {
			out = append(out, name)
		}
	}
	return out
}

func (c deployConfig) secrets() map[string]string {
	out := map[string]string{}
	for name, p := range c.SignIn {
		out["oidc-"+name] = p.ClientSecret
	}
	for name, key := range c.Models.Providers {
		out["provider-"+name] = key
	}
	return out
}

func (c deployConfig) nixOptions(sshKeys []string) map[string]any {
	providers := map[string]any{}
	for name, p := range c.SignIn {
		entry := map[string]any{"preset": p.Preset, "clientId": p.ClientID}
		set := func(key string, v any) {
			switch x := v.(type) {
			case string:
				if x != "" {
					entry[key] = x
				}
			case []string:
				if len(x) > 0 {
					entry[key] = x
				}
			}
		}
		set("issuer", p.Issuer)
		set("tenantId", p.TenantID)
		set("allowDomains", p.AllowDomains)
		set("allowEmails", p.AllowEmails)
		set("denyEmails", p.DenyEmails)
		set("allowGroups", p.AllowGroups)
		set("groupsClaim", p.GroupsClaim)
		providers[name] = entry
	}
	providerNames := make([]string, 0, len(c.Models.Providers))
	for name := range c.Models.Providers {
		providerNames = append(providerNames, name)
	}
	sort.Strings(providerNames)
	gateway := map[string]any{"providers": providerNames, "budgetReset": c.Models.BudgetReset}
	if len(c.Models.Default) > 0 {
		gateway["defaultModels"] = c.Models.Default
	}
	if c.Models.BudgetUSD != nil {
		gateway["defaultBudgetUsd"] = *c.Models.BudgetUSD
	}
	agents := map[string]any{}
	for name, a := range c.Agents {
		if a == nil {
			continue
		}
		agents[name] = map[string]any{"signIn": a.SignIn}
	}
	guest := map[string]any{"defaultAgent": c.DefaultAgent, "agents": agents}
	if c.Workspaces.MemoryMiB > 0 {
		guest["memMiB"] = c.Workspaces.MemoryMiB
	}
	if c.Workspaces.CPUs > 0 {
		guest["vcpu"] = c.Workspaces.CPUs
	}
	if c.Workspaces.DiskMiB > 0 {
		guest["stateMiB"] = c.Workspaces.DiskMiB
	}
	opts := map[string]any{
		"enable":       true,
		"publicUrl":    "https://" + c.Domain,
		"workspaceUrl": "https://ws." + c.Domain,
		"tls":          map[string]any{"acme": map[string]any{"email": c.Email}},
		"oidc":         map[string]any{"providers": providers},
		"gateway":      gateway,
		"guest":        guest,
		"deploy": map[string]any{
			"disk":         c.Disk,
			"sshKeys":      sshKeys,
			"sshAllowFrom": c.SSH.Allow,
		},
	}
	if c.Workspaces.MaxRunning > 0 {
		opts["capacity"] = c.Workspaces.MaxRunning
	}
	if c.Workspaces.IdleTimeout != "" {
		opts["idleTimeout"] = c.Workspaces.IdleTimeout
	}
	if c.Egress.Mode != "" || len(c.Egress.Rules) > 0 {
		egress := map[string]any{"rules": c.Egress.Rules}
		if c.Egress.Mode != "" {
			egress["mode"] = c.Egress.Mode
		}
		if c.Egress.Rules == nil {
			egress["rules"] = []egressRule{}
		}
		opts["egress"] = egress
	}
	return opts
}

func resolveSSHKeys(keys []string) ([]string, error) {
	home, _ := os.UserHomeDir()
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		if strings.HasPrefix(k, "ssh-") || strings.HasPrefix(k, "ecdsa-") || strings.HasPrefix(k, "sk-") {
			out = append(out, strings.TrimSpace(k))
			continue
		}
		path := k
		if rest, ok := strings.CutPrefix(k, "~/"); ok {
			path = filepath.Join(home, rest)
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("ssh key %s: %w", k, err)
		}
		for _, line := range strings.Split(string(raw), "\n") {
			if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(line, "#") {
				out = append(out, line)
			}
		}
	}
	return out, nil
}
