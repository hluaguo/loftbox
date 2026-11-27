package egressproxy_test

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"loftbox/internal/host/egressproxy"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

var alice = tenant.Derive("https://idp.test", "alice")

var bob = tenant.Derive("https://idp.test", "bob")

type staticPolicy struct {
	p  egressproxy.Policy
	ok bool
}

func (s staticPolicy) Policy() (egressproxy.Policy, bool) { return s.p, s.ok }

type fakeResolver map[string][]netip.Addr

func (f fakeResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	if ips, ok := f[host]; ok {
		return ips, nil
	}
	return nil, fmt.Errorf("no such host %s", host)
}

type redirectDialer struct {
	mu      sync.Mutex
	targets map[string]string
	dialed  []string
}

func (d *redirectDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	d.mu.Lock()
	d.dialed = append(d.dialed, address)
	target := d.targets[address]
	d.mu.Unlock()
	var nd net.Dialer
	return nd.DialContext(ctx, network, target)
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncBuffer) events(t *testing.T) []egressproxy.Event {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []egressproxy.Event
	for _, line := range strings.Split(strings.TrimSpace(s.buf.String()), "\n") {
		if line == "" {
			continue
		}
		var e egressproxy.Event
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			t.Fatal(err)
		}
		out = append(out, e)
	}
	return out
}

type env struct {
	proxyURL *url.URL
	audit    *syncBuffer
	dialer   *redirectDialer
	tlsSrv   *httptest.Server
	httpSrv  *httptest.Server
}

func setup(t *testing.T, policy egressproxy.PolicySource, slot *addr.Slot, opts ...func(*egressproxy.Config)) *env {
	t.Helper()
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "tls ok") }))
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "plain ok %s proxy-auth=%q", r.URL.Path, r.Header.Get("Proxy-Authorization"))
	}))
	t.Cleanup(tlsSrv.Close)
	t.Cleanup(httpSrv.Close)
	good := netip.MustParseAddr("203.0.113.10")
	dialer := &redirectDialer{targets: map[string]string{
		"203.0.113.10:443": tlsSrv.Listener.Addr().String(),
		"203.0.113.10:80":  httpSrv.Listener.Addr().String(),
	}}
	audit := &syncBuffer{}
	cfg := egressproxy.Config{
		Policy: policy,
		Tenants: func(s addr.Slot) (tenant.ID, bool) {
			return alice, s == 0
		},
		Audit: audit,
		Resolver: fakeResolver{
			"good.test":         {good},
			"www.good.test":     {good},
			"evil.test":         {good},
			"api.openai.com":    {good},
			"api.anthropic.com": {good},
			"rebind.test":       {good, netip.MustParseAddr("10.1.2.3")},
			"metadata.test":     {netip.MustParseAddr("169.254.169.254")},
			"lan.test":          {netip.MustParseAddr("192.168.1.10")},
			"self.test":         {netip.MustParseAddr("198.51.100.7")},
		},
		Dialer:      dialer,
		HostAddrs:   func() []netip.Addr { return []netip.Addr{netip.MustParseAddr("198.51.100.7")} },
		HelloWait:   2 * time.Second,
		DefaultSlot: slot,
	}
	for _, opt := range opts {
		opt(&cfg)
	}
	p := egressproxy.New(cfg)
	srv := httptest.NewServer(p)
	t.Cleanup(srv.Close)
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	return &env{proxyURL: u, audit: audit, dialer: dialer, tlsSrv: tlsSrv, httpSrv: httpSrv}
}

func (e *env) clientWithProxyUser(serverName, ident, token string) *http.Client {
	tr := httpx.Transport()
	u := *e.proxyURL
	if ident != "" {
		u.User = url.UserPassword(ident, token)
	}
	tr.Proxy = http.ProxyURL(&u)
	tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true, ServerName: serverName}
	return httpx.ClientFor(tr, 5*time.Second)
}

func (e *env) client(serverName string) *http.Client {
	return e.clientWithProxyUser(serverName, "", "")
}

var slot0 = addr.Slot(0)

func denylist(rules ...egressproxy.Rule) staticPolicy {
	return staticPolicy{p: egressproxy.Policy{Mode: "denylist", Rules: rules, ProviderHosts: []string{"api.openai.com", "anthropic.com"}}, ok: true}
}

func TestConnectWithMatchingSNI(t *testing.T) {
	e := setup(t, denylist(), &slot0)
	c := e.client("good.test")
	resp, err := c.Get("https://good.test/")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != "tls ok" {
		t.Fatalf("body %q", body)
	}
	c.CloseIdleConnections()
	evs := waitEvents(t, e.audit, 1)
	ev := evs[0]
	if ev.Action != "allow" || ev.Tenant != alice || ev.Host != "good.test" || ev.Port != 443 || ev.Method != "CONNECT" || ev.BytesUp == 0 || ev.BytesDown == 0 {
		t.Fatalf("audit %+v", ev)
	}
}

func waitEvents(t *testing.T, a *syncBuffer, n int) []egressproxy.Event {
	t.Helper()
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		if evs := a.events(t); len(evs) >= n {
			return evs
		}
		select {
		case <-deadline.C:
			t.Fatalf("waited for %d audit events, have %v", n, a.events(t))
		case <-tick.C:
		}
	}
}

func TestConnectWithMismatchedSNIIsCut(t *testing.T) {
	e := setup(t, denylist(), &slot0)
	tr := httpx.Transport()
	tr.Proxy = http.ProxyURL(e.proxyURL)
	tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true, ServerName: "api.openai.com"}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://good.test/", nil)
	if err != nil {
		t.Fatal(err)
	}
	if resp, err := tr.RoundTrip(req); err == nil {
		resp.Body.Close()
		t.Fatal("request with a mismatched SNI got through")
	}
	ev := waitEvents(t, e.audit, 1)[0]
	if ev.Action != "deny" || ev.Reason != "sni_mismatch" {
		t.Fatalf("audit %+v", ev)
	}
}

func TestDecisions(t *testing.T) {
	cases := []struct {
		name   string
		policy staticPolicy
		target string
		reason string
	}{
		{"provider host", denylist(), "api.openai.com:443", "provider_host"},
		{"provider subdomain", denylist(), "eu.anthropic.com:443", "provider_host"},
		{"provider host allowed by rule", denylist(egressproxy.Rule{Host: "api.openai.com", Action: "allow"}), "api.openai.com:443", "provider_host"},
		{"deny rule", denylist(egressproxy.Rule{Host: "*.good.test", Action: "deny"}), "www.good.test:443", "rule"},
		{"wildcard skips apex", staticPolicy{p: egressproxy.Policy{Mode: "allowlist", Rules: []egressproxy.Rule{{Host: "*.good.test", Action: "allow"}}}, ok: true}, "good.test:443", "not_allowed"},
		{"allowlist miss", staticPolicy{p: egressproxy.Policy{Mode: "allowlist"}, ok: true}, "good.test:443", "not_allowed"},
		{"ip literal", denylist(), "203.0.113.10:443", "ip_literal"},
		{"internal name", denylist(), "gateway.internal:443", "internal_host"},
		{"single label", denylist(), "intranet:443", "internal_host"},
		{"other port", denylist(), "good.test:22", "port"},
		{"metadata", denylist(), "metadata.test:443", "forbidden_address"},
		{"lan", denylist(), "lan.test:443", "forbidden_address"},
		{"own address", denylist(), "self.test:443", "forbidden_address"},
		{"mixed rebinding", denylist(), "rebind.test:443", "forbidden_address"},
		{"metadata literal allowed by rule", denylist(egressproxy.Rule{Host: "169.254.169.254", Action: "allow"}), "169.254.169.254:80", "forbidden_address"},
		{"no policy yet", staticPolicy{}, "good.test:443", "no_policy"},
		{"unresolvable", denylist(), "nx.test:443", "resolve_failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := setup(t, c.policy, &slot0)
			conn, err := net.Dial("tcp", e.proxyURL.Host)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", c.target, c.target)
			buf := make([]byte, 64)
			n, _ := conn.Read(buf)
			if strings.Contains(string(buf[:n]), " 200 ") {
				t.Fatalf("CONNECT %s allowed", c.target)
			}
			ev := waitEvents(t, e.audit, 1)[0]
			if ev.Action != "deny" || ev.Reason != c.reason || ev.Tenant != alice {
				t.Fatalf("audit %+v, want reason %s", ev, c.reason)
			}
			if len(e.dialer.dialed) != 0 {
				t.Fatalf("denied target was dialed: %v", e.dialer.dialed)
			}
		})
	}
}

func TestPlainHTTPForwarding(t *testing.T) {
	e := setup(t, denylist(), &slot0)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://good.test/path", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Proxy-Authorization", "Basic c2VjcmV0")
	resp, err := e.client("").Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != `plain ok /path proxy-auth=""` {
		t.Fatalf("body %q", body)
	}
	ev := waitEvents(t, e.audit, 1)[0]
	if ev.Action != "allow" || ev.Method != "GET" || ev.Port != 80 || ev.BytesDown == 0 {
		t.Fatalf("audit %+v", ev)
	}
}

func TestUnknownSlotIsDenied(t *testing.T) {
	e := setup(t, denylist(), nil)
	if resp, err := e.client("good.test").Get("https://good.test/"); err == nil {
		resp.Body.Close()
		t.Fatal("request from an unbound slot got through")
	}
	if ev := waitEvents(t, e.audit, 1)[0]; ev.Reason != "unknown_slot" {
		t.Fatalf("audit %+v", ev)
	}
}

func TestGatewayPolicyFailsClosedAndRefreshes(t *testing.T) {
	mode := "denylist"
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer egress-token" || r.URL.Path != "/control/egress" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		fmt.Fprintf(w, `{"mode":%q,"rules":[],"providerHosts":["api.openai.com"]}`, mode)
	}))
	defer srv.Close()
	gp := egressproxy.NewGatewayPolicy(srv.URL, secret.New([]byte("wrong")), srv.Client())
	if err := gp.Refresh(t.Context()); err == nil {
		t.Fatal("wrong token accepted")
	}
	if _, ok := gp.Policy(); ok {
		t.Fatal("policy available before a successful fetch")
	}
	gp = egressproxy.NewGatewayPolicy(srv.URL, secret.New([]byte("egress-token")), srv.Client())
	if err := gp.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	p, ok := gp.Policy()
	if !ok || p.Mode != "denylist" || p.ProviderHosts[0] != "api.openai.com" {
		t.Fatalf("policy %+v", p)
	}
	mu.Lock()
	mode = "bogus"
	mu.Unlock()
	if err := gp.Refresh(t.Context()); err == nil {
		t.Fatal("invalid mode accepted")
	}
	if p, _ := gp.Policy(); p.Mode != "denylist" {
		t.Fatal("bad refresh replaced the last good policy")
	}
}

func basicToken(ident, tok string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(ident+":"+tok))
}

func hmacString(key secret.Value, id tenant.ID, ident string) string {
	var buf bytes.Buffer
	_, _ = key.HMAC(string(id), ident).WriteTo(&buf)
	return buf.String()
}

func TestAgentIdentityAndAuth(t *testing.T) {
	idKey := secret.New([]byte("egress-identity-key"))
	e := setup(t, denylist(), &slot0, func(c *egressproxy.Config) { c.IdentityKey = idKey })

	c := e.clientWithProxyUser("good.test", "loft", hmacString(idKey, alice, "loft"))
	resp, err := c.Get("https://good.test/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	c.CloseIdleConnections()
	waitEvents(t, e.audit, 1)

	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://good.test/plain", nil)
	req.Header.Set("Proxy-Authorization", basicToken("terminal", hmacString(idKey, alice, "terminal")))
	resp, err = e.client("").Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	reqForged, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://good.test/forged", nil)
	reqForged.Header.Set("Proxy-Authorization", basicToken("loft", hmacString(idKey, bob, "loft")))
	resp, err = e.client("").Do(reqForged)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	reqAnon, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://good.test/anon", nil)
	resp, err = e.client("").Do(reqAnon)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	evs := waitEvents(t, e.audit, 4)
	if evs[0].Identity != "loft" || evs[1].Identity != "terminal" || evs[2].Identity != "guest" || evs[3].Identity != "guest" {
		t.Fatalf("identities = [%s, %s, %s, %s]", evs[0].Identity, evs[1].Identity, evs[2].Identity, evs[3].Identity)
	}
}

func TestPerAgentRulesAndSignInHosts(t *testing.T) {
	idKey := secret.New([]byte("egress-identity-key"))
	slotCfg := func(s addr.Slot) (egressproxy.SlotBinding, bool) {
		if s != 0 {
			return egressproxy.SlotBinding{}, false
		}
		return egressproxy.SlotBinding{
			Tenant: alice,
			Agents: map[string]egressproxy.AgentBinding{
				"codex":  {SignIn: "user", SignInHosts: []string{"api.openai.com"}},
				"claude": {SignIn: "gateway", SignInHosts: []string{"api.anthropic.com"}},
			},
		}, true
	}

	allowPolicy := staticPolicy{
		p: egressproxy.Policy{
			Mode:          "allowlist",
			ProviderHosts: []string{"api.openai.com", "api.anthropic.com"},
			Rules: []egressproxy.Rule{
				{Host: "good.test", Action: "allow", Agent: "loft"},
			},
		},
		ok: true,
	}
	e := setup(t, allowPolicy, &slot0, func(c *egressproxy.Config) {
		c.IdentityKey = idKey
		c.Slots = slotCfg
	})

	cLoft := e.clientWithProxyUser("good.test", "loft", hmacString(idKey, alice, "loft"))
	if resp, err := cLoft.Get("https://good.test/"); err != nil {
		t.Fatalf("loft good.test: %v", err)
	} else {
		resp.Body.Close()
	}
	cLoft.CloseIdleConnections()
	waitEvents(t, e.audit, 1)
	if resp, err := e.clientWithProxyUser("good.test", "codex", hmacString(idKey, alice, "codex")).Get("https://good.test/"); err == nil {
		resp.Body.Close()
		t.Fatal("codex bypassed per-agent allowlist rule")
	}

	cCodex := e.clientWithProxyUser("api.openai.com", "codex", hmacString(idKey, alice, "codex"))
	if resp, err := cCodex.Get("https://api.openai.com/"); err != nil {
		t.Fatalf("codex user signIn host: %v", err)
	} else {
		resp.Body.Close()
	}
	cCodex.CloseIdleConnections()
	waitEvents(t, e.audit, 3)
	for _, tc := range []struct {
		ident string
		host  string
	}{
		{"loft", "api.openai.com"},
		{"terminal", "api.openai.com"},
		{"", "api.openai.com"},
		{"claude", "api.anthropic.com"},
	} {
		tok := ""
		if tc.ident != "" {
			tok = hmacString(idKey, alice, tc.ident)
		}
		if resp, err := e.clientWithProxyUser(tc.host, tc.ident, tok).Get("https://" + tc.host + "/"); err == nil {
			resp.Body.Close()
			t.Fatalf("%q reached %s without user signIn", tc.ident, tc.host)
		}
	}

	evs := waitEvents(t, e.audit, 7)
	if evs[2].Action != "allow" || evs[2].Identity != "codex" || evs[2].Host != "api.openai.com" || evs[2].BytesDown == 0 {
		t.Fatalf("codex signIn audit = %+v", evs[2])
	}
	if evs[6].Action != "deny" || evs[6].Identity != "claude" || evs[6].Reason != "provider_host" {
		t.Fatalf("claude gateway signIn audit = %+v", evs[6])
	}

	denyPolicy := denylist(egressproxy.Rule{Host: "evil.test", Action: "deny", Agent: "loft"})
	e2 := setup(t, denyPolicy, &slot0, func(c *egressproxy.Config) {
		c.IdentityKey = idKey
		c.Slots = slotCfg
	})
	if resp, err := e2.clientWithProxyUser("evil.test", "loft", hmacString(idKey, alice, "loft")).Get("https://evil.test/"); err == nil {
		resp.Body.Close()
		t.Fatal("loft bypassed per-agent deny rule")
	}
	cCodex2 := e2.clientWithProxyUser("evil.test", "codex", hmacString(idKey, alice, "codex"))
	if resp, err := cCodex2.Get("https://evil.test/"); err != nil {
		t.Fatalf("loft deny rule blocked codex: %v", err)
	} else {
		resp.Body.Close()
	}
	cCodex2.CloseIdleConnections()
}

func TestSlotBindingsReadsAgentsJSON(t *testing.T) {
	dir := t.TempDir()
	cfgDir := filepath.Join(dir, "0", "config")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "identity.json"), []byte(`{"tenant":"`+string(alice)+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "agents.json"), []byte(`{"defaultAgent":"codex","agents":[{"name":"codex","signIn":"user","signInHosts":["api.openai.com"]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	fn := egressproxy.SlotBindings(dir)
	b, ok := fn(addr.Slot(0))
	if !ok || b.Tenant != alice || b.Agents["codex"].SignIn != "user" || len(b.Agents["codex"].SignInHosts) != 1 || b.Agents["codex"].SignInHosts[0] != "api.openai.com" {
		t.Fatalf("slot binding = %+v ok=%v", b, ok)
	}
}
