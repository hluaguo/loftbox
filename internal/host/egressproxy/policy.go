package egressproxy

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"loftbox/internal/shared/secret"
)

type Rule struct {
	Host   string `json:"host"`
	Action string `json:"action"`
	Agent  string `json:"agent,omitempty"`
}

type Policy struct {
	Mode          string   `json:"mode"`
	Rules         []Rule   `json:"rules"`
	ProviderHosts []string `json:"providerHosts"`
	exactRules    map[string][]Rule
	wildcardRules map[string][]Rule
}

const (
	allow = "allow"
	deny  = "deny"
)

var internalSuffixes = []string{".internal", ".local", ".localhost", ".localdomain", ".home.arpa"}

func matches(pattern, host string) bool {
	if suffix, ok := strings.CutPrefix(pattern, "*."); ok {
		return strings.HasSuffix(host, "."+suffix)
	}
	return pattern == host
}

func (p Policy) decide(host, identity string, signInHosts []string) (string, string) {
	if host == "localhost" || !strings.Contains(host, ".") && !isIP(host) {
		return deny, "internal_host"
	}
	for _, s := range internalSuffixes {
		if strings.HasSuffix(host, s) {
			return deny, "internal_host"
		}
	}
	for _, pattern := range signInHosts {
		if matches(strings.ToLower(pattern), host) {
			return allow, "sign_in_host"
		}
	}
	for _, provider := range p.ProviderHosts {
		if host == provider || strings.HasSuffix(host, "."+provider) {
			return deny, "provider_host"
		}
	}
	if action := p.ruleAction(host, identity); action != "" {
		return action, "rule"
	}
	switch {
	case isIP(host):
		return deny, "ip_literal"
	case p.Mode == "allowlist":
		return deny, "not_allowed"
	case p.Mode == "denylist":
		return allow, "default"
	}
	return deny, "no_policy"
}

func (p *Policy) indexRules() {
	p.exactRules = make(map[string][]Rule)
	p.wildcardRules = make(map[string][]Rule)
	for _, r := range p.Rules {
		if strings.HasPrefix(r.Host, "*.") {
			suffix := r.Host[1:] // Include the dot so a wildcard skips its apex.
			p.wildcardRules[suffix] = append(p.wildcardRules[suffix], r)
		} else {
			p.exactRules[r.Host] = append(p.exactRules[r.Host], r)
		}
	}
}

func (p Policy) ruleAction(host, identity string) string {
	action := ""
	consider := func(rules []Rule) {
		for _, r := range rules {
			if (r.Agent != "" && r.Agent != identity) || !matches(r.Host, host) {
				continue
			}
			if r.Action == deny {
				action = deny
				return
			}
			action = allow
		}
	}
	if p.exactRules == nil {
		consider(p.Rules)
		return action
	}
	consider(p.exactRules[host])
	if len(p.wildcardRules) == 0 {
		return action
	}
	for i := 0; i < len(host) && action != deny; i++ {
		if host[i] == '.' {
			consider(p.wildcardRules[host[i:]])
		}
	}
	return action
}

func isIP(host string) bool {
	_, err := netip.ParseAddr(host)
	return err == nil
}

type PolicySource interface {
	Policy() (Policy, bool)
}

type GatewayPolicy struct {
	url    string
	token  secret.Value
	client *http.Client
	mu     sync.Mutex
	cur    Policy
	ok     bool
}

func NewGatewayPolicy(controlURL string, token secret.Value, client *http.Client) *GatewayPolicy {
	return &GatewayPolicy{url: strings.TrimRight(controlURL, "/") + "/control/egress", token: token, client: client}
}

func (g *GatewayPolicy) Policy() (Policy, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.cur, g.ok
}

func (g *GatewayPolicy) Refresh(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.url, nil)
	if err != nil {
		return fmt.Errorf("egress policy request: %w", err)
	}
	g.token.SetHeader(req.Header, "Authorization", "Bearer ")
	resp, err := g.client.Do(req)
	if err != nil {
		return fmt.Errorf("fetch egress policy: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("fetch egress policy: status %d", resp.StatusCode)
	}
	var p Policy
	if err := json.NewDecoder(resp.Body).Decode(&p); err != nil {
		return fmt.Errorf("decode egress policy: %w", err)
	}
	if p.Mode != "denylist" && p.Mode != "allowlist" {
		return fmt.Errorf("egress policy mode %q", p.Mode)
	}
	p.indexRules()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.cur, g.ok = p, true
	return nil
}

func (g *GatewayPolicy) Run(ctx context.Context, every time.Duration, onError func(error)) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		if err := g.Refresh(ctx); err != nil {
			onError(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
