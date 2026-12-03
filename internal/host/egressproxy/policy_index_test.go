package egressproxy

import "testing"

func TestIndexedRulePrecedence(t *testing.T) {
	p := Policy{
		Mode: "allowlist",
		Rules: []Rule{
			{Host: "*.example.com", Action: allow},
			{Host: "*.dev.example.com", Action: deny, Agent: "codex"},
			{Host: "git.dev.example.com", Action: allow, Agent: "codex"},
			{Host: "blocked.example.com", Action: deny},
		},
		ProviderHosts: []string{"provider.example.com"},
	}
	p.indexRules()
	for _, tc := range []struct{ host, agent, action, reason string }{
		{"example.com", "guest", deny, "not_allowed"},
		{"git.dev.example.com", "guest", allow, "rule"},
		{"git.dev.example.com", "codex", deny, "rule"},
		{"blocked.example.com", "guest", deny, "rule"},
		{"api.provider.example.com", "guest", deny, "provider_host"},
		{"auth.provider.example.com", "codex", allow, "sign_in_host"},
		{"host.local", "guest", deny, "internal_host"},
	} {
		action, reason := p.decide(tc.host, tc.agent, []string{"auth.provider.example.com", "host.local"})
		if action != tc.action || reason != tc.reason {
			t.Errorf("%s %s: got %s (%s), want %s (%s)", tc.agent, tc.host, action, reason, tc.action, tc.reason)
		}
	}
}
