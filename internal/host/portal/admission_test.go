package portal

import (
	"encoding/json"
	"errors"
	"testing"
)

func claims(t *testing.T, v map[string]any) map[string]json.RawMessage {
	t.Helper()
	out := map[string]json.RawMessage{}
	for k, val := range v {
		data, err := json.Marshal(val)
		if err != nil {
			t.Fatal(err)
		}
		out[k] = data
	}
	return out
}

func TestAdmission(t *testing.T) {
	google := ProviderConfig{Preset: Google, AllowDomains: []string{"example.com"}, AllowEmails: []string{"guest@gmail.com"}, DenyEmails: []string{"fired@example.com"}, Admins: []string{"ops@example.com"}}
	ms := ProviderConfig{Preset: Microsoft, Directory: "tid-1", AllowGroups: []string{"grp-loft"}}
	generic := ProviderConfig{Preset: Generic, Issuer: "https://idp", GroupsClaim: "memberOf", AllowDomains: []string{"corp.test"}, AllowGroups: []string{"loft-users"}, AdminGroups: []string{"loft-admins"}}
	empty := ProviderConfig{Preset: Generic, Issuer: "https://idp"}
	cases := []struct {
		name string
		p    ProviderConfig
		c    map[string]any
		role Role
	}{
		{"google workspace domain", google, map[string]any{"sub": "1", "email": "a@example.com", "email_verified": true, "hd": "example.com"}, RoleUser},
		{"google domain needs hd, not email", google, map[string]any{"sub": "1", "email": "a@example.com", "email_verified": true}, ""},
		{"google allowed email", google, map[string]any{"sub": "1", "email": "Guest@Gmail.com", "email_verified": true}, RoleUser},
		{"google unverified email", google, map[string]any{"sub": "1", "email": "guest@gmail.com", "email_verified": false}, ""},
		{"google string verified", google, map[string]any{"sub": "1", "email": "guest@gmail.com", "email_verified": "true"}, RoleUser},
		{"google deny wins", google, map[string]any{"sub": "1", "email": "fired@example.com", "email_verified": true, "hd": "example.com"}, ""},
		{"google admin", google, map[string]any{"sub": "1", "email": "ops@example.com", "email_verified": true, "hd": "example.com"}, RoleAdmin},
		{"google unverified admin", google, map[string]any{"sub": "1", "email": "ops@example.com", "email_verified": false, "hd": "example.com"}, RoleUser},
		{"ms group", ms, map[string]any{"sub": "1", "tid": "tid-1", "groups": []string{"grp-loft"}}, RoleUser},
		{"ms app role", ms, map[string]any{"sub": "1", "tid": "tid-1", "roles": []string{"grp-loft", "loftbox.admin"}}, RoleAdmin},
		{"ms wrong tenant", ms, map[string]any{"sub": "1", "tid": "tid-2", "groups": []string{"grp-loft"}}, ""},
		{"ms email never admits", ms, map[string]any{"sub": "1", "tid": "tid-1", "email": "a@example.com", "email_verified": true}, ""},
		{"generic custom groups claim", generic, map[string]any{"sub": "1", "memberOf": []string{"loft-users"}}, RoleUser},
		{"generic single string group", generic, map[string]any{"sub": "1", "memberOf": "loft-admins"}, ""},
		{"generic admin group needs admission", generic, map[string]any{"sub": "1", "memberOf": []string{"loft-users", "loft-admins"}}, RoleAdmin},
		{"generic domain", generic, map[string]any{"sub": "1", "email": "x@corp.test", "email_verified": true}, RoleUser},
		{"generic lookalike domain", generic, map[string]any{"sub": "1", "email": "x@evilcorp.test", "email_verified": true}, ""},
		{"no allow rule admits nobody", empty, map[string]any{"sub": "1", "email": "x@corp.test", "email_verified": true, "groups": []string{"a"}}, ""},
	}
	for _, c := range cases {
		id, err := parseIdentity(claims(t, c.c), c.p.GroupsClaim)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		role, err := c.p.admit(id)
		if c.role == "" {
			if !errors.Is(err, errNotAdmitted) {
				t.Errorf("%s: admitted as %q", c.name, role)
			}
			continue
		}
		if err != nil || role != c.role {
			t.Errorf("%s: role %q err %v, want %q", c.name, role, err, c.role)
		}
	}
}

func TestIdentityNeedsSubject(t *testing.T) {
	if _, err := parseIdentity(claims(t, map[string]any{"email": "a@b"}), ""); !errors.Is(err, errNoSubject) {
		t.Fatalf("err %v", err)
	}
}

func TestConfigValidation(t *testing.T) {
	good := Config{PublicURL: "https://loft.test", WorkspaceURL: "https://ws.loft.test", Capacity: 2, StateMiB: 20480, MemMiB: 6144, Providers: map[string]ProviderConfig{"g": {Preset: Google, ClientID: "c"}}}
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*Config){
		"same origin":    func(c *Config) { c.WorkspaceURL = "https://loft.test" },
		"path in origin": func(c *Config) { c.PublicURL = "https://loft.test/app" },
		"no providers":   func(c *Config) { c.Providers = nil },
		"zero capacity":  func(c *Config) { c.Capacity = 0 },
		"no memory":      func(c *Config) { c.MemMiB = 0 },
		"ms email rules": func(c *Config) {
			c.Providers = map[string]ProviderConfig{"m": {Preset: Microsoft, ClientID: "c", Directory: "t", AllowDomains: []string{"x"}}}
		},
		"unknown preset": func(c *Config) { c.Providers = map[string]ProviderConfig{"x": {Preset: "okta", ClientID: "c"}} },
	} {
		c := good
		mutate(&c)
		if err := c.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
