package portal

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"

	"loftbox/internal/shared/tenant"
)

type SignInMode string

const (
	SignInGateway SignInMode = "gateway"
	SignInUser    SignInMode = "user"
)

func (m SignInMode) Valid() bool {
	return m == SignInGateway || m == SignInUser
}

var agentNamePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,15}$`)

func ValidAgentName(name string) bool {
	return name != "guest" && name != "terminal" && agentNamePattern.MatchString(name)
}

type TenantScope struct {
	All  bool
	List []tenant.ID
}

func (s TenantScope) Allows(id tenant.ID) bool {
	return s.All || slices.Contains(s.List, id)
}

func (s TenantScope) MarshalJSON() ([]byte, error) {
	if s.All {
		return json.Marshal("all")
	}
	if len(s.List) == 0 {
		return json.Marshal("none")
	}
	return json.Marshal(s.List)
}

func (s *TenantScope) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) > 0 && trimmed[0] == '"' {
		var str string
		if err := json.Unmarshal(trimmed, &str); err != nil {
			return fmt.Errorf("tenants scope: %w", err)
		}
		switch str {
		case "all":
			*s = TenantScope{All: true}
			return nil
		case "none":
			*s = TenantScope{}
			return nil
		default:
			return fmt.Errorf("tenants scope %q must be all, none, or an array of tenant ids", str)
		}
	}
	var ids []tenant.ID
	if err := json.Unmarshal(trimmed, &ids); err != nil {
		return fmt.Errorf("tenants scope: %w", err)
	}
	out := make([]tenant.ID, 0, len(ids))
	for _, raw := range ids {
		parsed, err := tenant.Parse(string(raw))
		if err != nil {
			return err
		}
		if !slices.Contains(out, parsed) {
			out = append(out, parsed)
		}
	}
	*s = TenantScope{List: out}
	return nil
}

type AgentPolicy struct {
	Tenants TenantScope `json:"tenants"`
	SignIn  SignInMode  `json:"signIn"`
}

func (p AgentPolicy) Validate() error {
	if !p.SignIn.Valid() {
		return fmt.Errorf("signIn %q must be gateway or user", p.SignIn)
	}
	return nil
}

type AgentOverride struct {
	Tenant  tenant.ID  `json:"tenant"`
	Enabled *bool      `json:"enabled,omitempty"`
	SignIn  SignInMode `json:"signIn,omitempty"`
}

func (o AgentOverride) Validate() error {
	if _, err := tenant.Parse(string(o.Tenant)); err != nil {
		return err
	}
	if o.Enabled == nil && o.SignIn == "" {
		return errors.New("override requires enabled or signIn")
	}
	if o.SignIn != "" && !o.SignIn.Valid() {
		return fmt.Errorf("signIn %q must be gateway or user", o.SignIn)
	}
	return nil
}

type AgentConfig struct {
	Label       string      `json:"label"`
	SignInHosts []string    `json:"signInHosts,omitempty"`
	Policy      AgentPolicy `json:"policy"`
}
