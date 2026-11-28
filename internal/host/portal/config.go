package portal

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"
)

type Preset string

const (
	Google    Preset = "google"
	Microsoft Preset = "microsoft"
	Generic   Preset = "generic"
	Dex       Preset = "dex"
)

type ProviderConfig struct {
	Preset           Preset   `json:"preset"`
	Issuer           string   `json:"issuer,omitempty"`
	Directory        string   `json:"tenantId,omitempty"`
	ClientID         string   `json:"clientId"`
	ClientSecretFile string   `json:"clientSecretFile"`
	DenyEmails       []string `json:"denyEmails,omitempty"`
	AllowEmails      []string `json:"allowEmails,omitempty"`
	AllowDomains     []string `json:"allowDomains,omitempty"`
	AllowGroups      []string `json:"allowGroups,omitempty"`
	GroupsClaim      string   `json:"groupsClaim,omitempty"`
	Admins           []string `json:"admins,omitempty"`
	AdminGroups      []string `json:"adminGroups,omitempty"`
	AdminRole        string   `json:"adminRole,omitempty"`
}

type Duration struct{ time.Duration }

func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return fmt.Errorf("duration: %w", err)
	}
	v, err := time.ParseDuration(s)
	if err != nil {
		return fmt.Errorf("duration: %w", err)
	}
	d.Duration = v
	return nil
}

type Config struct {
	PublicURL             string                    `json:"publicUrl"`
	WorkspaceURL          string                    `json:"workspaceUrl"`
	Listen                string                    `json:"listen"`
	DB                    string                    `json:"db"`
	StateDir              string                    `json:"stateDir"`
	GatewayControl        string                    `json:"gatewayControl"`
	GatewayAdminTokenFile string                    `json:"gatewayAdminTokenFile"`
	EgressIdentityKeyFile string                    `json:"egressIdentityKeyFile"`
	EgressAudit           string                    `json:"egressAudit"`
	Capacity              int                       `json:"capacity"`
	StateMiB              int                       `json:"stateMiB"`
	MemMiB                int                       `json:"memMiB"`
	SlotOverheadMiB       int                       `json:"slotOverheadMiB"`
	IdleTimeout           Duration                  `json:"idleTimeout"`
	ReadyTimeout          Duration                  `json:"readyTimeout"`
	SessionTTL            Duration                  `json:"sessionTtl"`
	DefaultAgent          string                    `json:"defaultAgent"`
	Agents                map[string]AgentConfig    `json:"agents"`
	Providers             map[string]ProviderConfig `json:"providers"`
}

func LoadConfig(path string) (Config, error) {
	f, err := os.Open(path)
	if err != nil {
		return Config{}, fmt.Errorf("open config: %w", err)
	}
	defer f.Close()
	var c Config
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	return c, c.Validate()
}

func (c *Config) Validate() error {
	var errs []error
	pub, perr := url.Parse(c.PublicURL)
	ws, werr := url.Parse(c.WorkspaceURL)
	switch {
	case perr != nil || pub.Host == "" || pub.Path != "" && pub.Path != "/":
		errs = append(errs, fmt.Errorf("publicUrl %q must be an origin", c.PublicURL))
	case werr != nil || ws.Host == "" || ws.Path != "" && ws.Path != "/":
		errs = append(errs, fmt.Errorf("workspaceUrl %q must be an origin", c.WorkspaceURL))
	case pub.Host == ws.Host:
		errs = append(errs, errors.New("publicUrl and workspaceUrl must be different origins (P8)"))
	}
	c.PublicURL = strings.TrimRight(c.PublicURL, "/")
	c.WorkspaceURL = strings.TrimRight(c.WorkspaceURL, "/")
	if c.Capacity <= 0 || c.Capacity > 254 {
		errs = append(errs, fmt.Errorf("capacity %d must be 1-254", c.Capacity))
	}
	if c.StateMiB < 1024 {
		errs = append(errs, fmt.Errorf("stateMiB %d is below 1024", c.StateMiB))
	}
	if c.MemMiB <= 0 {
		errs = append(errs, fmt.Errorf("memMiB %d must be positive: a wake cannot be sized against memory without it", c.MemMiB))
	}
	if c.SlotOverheadMiB < 0 {
		errs = append(errs, fmt.Errorf("slotOverheadMiB %d must not be negative", c.SlotOverheadMiB))
	}
	if c.IdleTimeout.Duration <= 0 {
		c.IdleTimeout.Duration = 30 * time.Minute
	}
	if c.ReadyTimeout.Duration <= 0 {
		c.ReadyTimeout.Duration = 120 * time.Second
	}
	if c.SessionTTL.Duration <= 0 {
		c.SessionTTL.Duration = 8 * time.Hour
	}
	if len(c.Providers) == 0 {
		errs = append(errs, errors.New("at least one OIDC provider is required"))
	}
	for name, p := range c.Providers {
		if err := p.validate(); err != nil {
			errs = append(errs, fmt.Errorf("provider %s: %w", name, err))
		}
	}
	if len(c.Agents) > 0 {
		if _, ok := c.Agents[c.DefaultAgent]; !ok {
			errs = append(errs, fmt.Errorf("defaultAgent %q is not in agents", c.DefaultAgent))
		}
		for name, a := range c.Agents {
			if !ValidAgentName(name) {
				errs = append(errs, fmt.Errorf("agent %q: invalid name", name))
			}
			if a.Label == "" {
				errs = append(errs, fmt.Errorf("agent %q: label is required", name))
			}
			if err := a.Policy.Validate(); err != nil {
				errs = append(errs, fmt.Errorf("agent %q: %w", name, err))
			}
		}
	}
	return errors.Join(errs...)
}

func (p ProviderConfig) validate() error {
	if p.ClientID == "" {
		return errors.New("clientId is required")
	}
	switch p.Preset {
	case Google, Dex:
	case Microsoft:
		if p.Directory == "" {
			return errors.New("microsoft needs tenantId")
		}
		if len(p.AllowEmails)+len(p.AllowDomains)+len(p.DenyEmails) > 0 {
			return errors.New("microsoft admits by groups or roles only; email rules are not allowed")
		}
	case Generic:
		if p.Issuer == "" {
			return errors.New("generic needs issuer")
		}
	default:
		return fmt.Errorf("unknown preset %q", p.Preset)
	}
	if p.Preset == Dex && p.Issuer == "" {
		return errors.New("dex needs issuer")
	}
	return nil
}

func (p ProviderConfig) issuer() string {
	switch p.Preset {
	case Google:
		return "https://accounts.google.com"
	case Microsoft:
		return "https://login.microsoftonline.com/" + p.Directory + "/v2.0"
	}
	return p.Issuer
}
