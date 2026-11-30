package portal_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/host/portal"
	"loftbox/internal/host/slotvm"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type idp struct {
	t        *testing.T
	srv      *httptest.Server
	mux      *http.ServeMux
	issuer   string
	key      *rsa.PrivateKey
	mu       sync.Mutex
	codes    map[string]grant
	claims   map[string]map[string]any
	nonce    string
	nextCode uint64
}

type grant struct {
	claims    map[string]any
	nonce     string
	challenge string
	redirect  string
}

func newIDP(t *testing.T) *idp {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	p := &idp{t: t, key: key, codes: map[string]grant{}, claims: map[string]map[string]any{}}
	mux := http.NewServeMux()
	p.mux = mux
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, 200, map[string]any{
			"issuer": p.issuer, "authorization_endpoint": p.srv.URL + "/authorize", "token_endpoint": p.srv.URL + "/token",
			"jwks_uri": p.srv.URL + "/jwks", "id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("GET /jwks", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, 200, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("POST /token", p.token)
	p.srv = httptest.NewServer(mux)
	p.issuer = p.srv.URL
	t.Cleanup(p.srv.Close)
	return p
}

func (p *idp) authorize(authURL, account string) string {
	p.t.Helper()
	callback, err := p.grantFor(authURL, account)
	if err != nil {
		p.t.Fatal(err)
	}
	return callback
}

func (p *idp) grantFor(authURL, account string) (string, error) {
	u, err := url.Parse(authURL)
	if err != nil {
		return "", err
	}
	q := u.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" || q.Get("nonce") == "" || q.Get("client_id") != "portal-client" {
		return "", fmt.Errorf("authorize request missing PKCE/nonce: %s", authURL)
	}
	p.mu.Lock()
	p.nextCode++
	code := fmt.Sprintf("code-%d", p.nextCode)
	nonce := q.Get("nonce")
	if p.nonce != "" {
		nonce = p.nonce
	}
	p.codes[code] = grant{claims: p.claims[account], nonce: nonce, challenge: q.Get("code_challenge"), redirect: q.Get("redirect_uri")}
	p.mu.Unlock()
	return q.Get("redirect_uri") + "?state=" + url.QueryEscape(q.Get("state")) + "&code=" + code, nil
}

func (p *idp) token(w http.ResponseWriter, r *http.Request) {
	client, pass, ok := r.BasicAuth()
	if !ok || client != "portal-client" || pass != "portal-secret" {
		httpx.WriteJSON(w, 401, map[string]string{"error": "invalid_client"})
		return
	}
	if err := r.ParseForm(); err != nil {
		httpx.WriteJSON(w, 400, map[string]string{"error": "invalid_request"})
		return
	}
	p.mu.Lock()
	g, ok := p.codes[r.Form.Get("code")]
	delete(p.codes, r.Form.Get("code"))
	p.mu.Unlock()
	sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
	if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != g.challenge || r.Form.Get("redirect_uri") != g.redirect {
		httpx.WriteJSON(w, 400, map[string]string{"error": "invalid_grant"})
		return
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: p.key, KeyID: "k1"}}, nil)
	if err != nil {
		p.t.Error(err)
		return
	}
	claims := map[string]any{"iss": p.issuer, "aud": "portal-client", "exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(), "nonce": g.nonce}
	for k, v := range g.claims {
		claims[k] = v
	}
	tok, err := jwt.Signed(signer).Claims(claims).Serialize()
	if err != nil {
		p.t.Error(err)
		return
	}
	httpx.WriteJSON(w, 200, map[string]string{"id_token": tok, "token_type": "Bearer", "access_token": "x"})
}

type fixtureDiscovery struct {
	issuer string
	origin *url.URL
	next   http.RoundTripper
}

func (f fixtureDiscovery) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Method == http.MethodGet && r.URL.String() == f.issuer+"/.well-known/openid-configuration" {
		r = r.Clone(r.Context())
		target := *f.origin
		target.Path = "/.well-known/openid-configuration"
		r.URL = &target
		r.Host = ""
	}
	return f.next.RoundTrip(r)
}

func (p *idp) client() *http.Client {
	p.t.Helper()
	origin, err := url.Parse(p.srv.URL)
	if err != nil {
		p.t.Fatal(err)
	}
	return httpx.ClientFor(fixtureDiscovery{issuer: p.issuer, origin: origin, next: httpx.Transport()}, 5*time.Second)
}

type fakeUnits struct {
	mu       sync.Mutex
	active   map[string]bool
	starts   []string
	failStop bool
}

func (u *fakeUnits) Start(_ context.Context, unit string) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.active[unit] = true
	u.starts = append(u.starts, unit)
	return nil
}

func (u *fakeUnits) Stop(_ context.Context, unit string) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.failStop {
		return fmt.Errorf("%s will not stop", unit)
	}
	u.active[unit] = false
	return nil
}

func (u *fakeUnits) started() []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return slices.Clone(u.starts)
}

func (u *fakeUnits) Active(_ context.Context, unit string) (bool, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.active[unit], nil
}

type fakeMemory struct {
	available int
	err       error
}

func (m fakeMemory) AvailableMiB() (int, error) { return m.available, m.err }

type fakeImager struct{}

func (fakeImager) Create(_ context.Context, path string, mib int) error {
	return os.WriteFile(path, []byte(fmt.Sprintf("ext4 %d", mib)), 0o600)
}

type fakeSlotGIDs struct{ gid int }

func (g fakeSlotGIDs) GID(addr.Slot) (int, error) { return g.gid, nil }

type fakeProber struct {
	mu        sync.Mutex
	ready     map[tenant.ID]bool
	busy      map[tenant.ID]bool
	lastInput map[tenant.ID]int64
	keys      map[tenant.ID]string
}

func (p *fakeProber) Status(_ context.Context, s addr.Slot, id tenant.ID, key secret.Value) (portal.LoftdStatus, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if want, ok := p.keys[id]; ok && !key.EqualString(want) {
		return portal.LoftdStatus{}, fmt.Errorf("wrong loftd key")
	}
	return portal.LoftdStatus{Ready: p.ready[id], Busy: p.busy[id], LastInput: p.lastInput[id]}, nil
}

func (p *fakeProber) set(id tenant.ID, ready, busy bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ready[id], p.busy[id] = ready, busy
}

func (p *fakeProber) setLastInput(id tenant.ID, ts int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.lastInput[id] = ts
}

type env struct {
	t              *testing.T
	idp            *idp
	gw             *gateway.Gateway
	gwControl      *httptest.Server
	gwInfer        *httptest.Server
	cfg            portal.Config
	srv            *portal.Server
	portal         *httptest.Server
	units          *fakeUnits
	prober         *fakeProber
	sessionControl portal.SessionControl
	memory         slotvm.Memory
	clock          *clock.Fake
	stateDir       string
}

func newEnv(t *testing.T, capacity int, mutate ...func(*portal.ProviderConfig)) *env {
	t.Helper()
	e := prepareEnv(t, capacity, mutate...)
	e.start()
	return e
}

func prepareEnv(t *testing.T, capacity int, mutate ...func(*portal.ProviderConfig)) *env {
	t.Helper()
	dir := t.TempDir()
	write := func(name, v string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(v+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	st := stub.New()
	up := httptest.NewServer(st.Handler())
	t.Cleanup(up.Close)
	fake := clock.NewFake(time.Now().UTC().Truncate(time.Second))
	gw, err := gateway.New(t.Context(), gateway.Config{
		DB: filepath.Join(dir, "gateway.db"), SecretsDir: dir, AdminTokenFile: write("gw-admin", "gw-admin-token"), EgressTokenFile: write("gw-egress", "gw-egress-token"),
		GuestURL: "http://gateway.internal",
		Providers: []gateway.Provider{{Name: "stub", Keyless: true, Models: []gateway.Model{
			{ID: "stub-completions", API: gateway.Completions, BaseURL: up.URL + "/v1", Cost: &gateway.Cost{Input: 1, Output: 1}, ContextWindow: 100, MaxTokens: 10},
		}}},
		Defaults: gateway.Defaults{Models: []string{"stub-completions"}, BudgetUSD: 5, BudgetReset: gateway.Monthly, RPM: 100},
		Egress:   gateway.EgressPolicy{Mode: gateway.Denylist},
	}, gateway.Options{Clock: fake, Prices: &gateway.Prices{}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gw.Close() })
	gwControl := httptest.NewServer(gw.Control())
	t.Cleanup(gwControl.Close)
	gwInfer := httptest.NewServer(gw.Inference())
	t.Cleanup(gwInfer.Close)
	p := newIDP(t)
	pc := portal.ProviderConfig{Preset: portal.Generic, Issuer: p.srv.URL, ClientID: "portal-client", ClientSecretFile: write("oidc", "portal-secret"), AllowDomains: []string{"corp.test"}, AdminGroups: []string{"admins"}}
	for _, m := range mutate {
		m(&pc)
	}
	switch pc.Preset {
	case portal.Google:
		p.issuer = "https://accounts.google.com"
	case portal.Microsoft:
		p.issuer = "https://login.microsoftonline.com/" + pc.Directory + "/v2.0"
	}
	p.claims["alice"] = map[string]any{"sub": "alice-sub", "email": "alice@corp.test", "email_verified": true, "name": "Alice", "groups": []string{"admins"}}
	p.claims["bob"] = map[string]any{"sub": "bob-sub", "email": "bob@corp.test", "email_verified": true, "name": "Bob"}
	p.claims["mallory"] = map[string]any{"sub": "m-sub", "email": "mallory@evil.test", "email_verified": true}
	e := &env{t: t, idp: p, gw: gw, gwControl: gwControl, gwInfer: gwInfer, clock: fake, stateDir: filepath.Join(dir, "state"),
		memory: fakeMemory{available: 65536},
		units:  &fakeUnits{active: map[string]bool{}},
		prober: &fakeProber{ready: map[tenant.ID]bool{}, busy: map[tenant.ID]bool{}, lastInput: map[tenant.ID]int64{}, keys: map[tenant.ID]string{}},
	}
	e.cfg = portal.Config{
		PublicURL: "http://loft.test", WorkspaceURL: "http://ws.loft.test", DB: filepath.Join(dir, "portal.db"), StateDir: e.stateDir,
		GatewayControl: gwControl.URL, GatewayAdminTokenFile: write("gw-admin2", "gw-admin-token"), EgressIdentityKeyFile: write("egress-id", "egress-identity-secret"), EgressAudit: filepath.Join(dir, "audit.jsonl"),
		Capacity: capacity, StateMiB: 2048, MemMiB: 6144, SlotOverheadMiB: 256,
		DefaultAgent: "loft",
		Agents: map[string]portal.AgentConfig{
			"loft": {Label: "Loft", Policy: portal.AgentPolicy{Tenants: portal.TenantScope{All: true}, SignIn: portal.SignInGateway}},
			"byok": {Label: "BYOK", SignInHosts: []string{"api.openai.com"}, Policy: portal.AgentPolicy{SignIn: portal.SignInUser}},
		},
		Providers: map[string]portal.ProviderConfig{"corp": pc},
	}
	for n := range capacity {
		share := filepath.Join(e.stateDir, "slots", fmt.Sprint(n), "config")
		if err := os.MkdirAll(share, 0o770); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(share, 0o770); err != nil {
			t.Fatal(err)
		}
	}
	return e
}

func (e *env) start() {
	e.t.Helper()
	web := fstest.MapFS{"portal/index.html": {Data: []byte("<!doctype html>portal")}, "admin/index.html": {Data: []byte("<!doctype html>admin")}}
	srv, err := portal.New(e.t.Context(), e.cfg, portal.Deps{Units: e.units, Imager: fakeImager{}, Prober: e.prober, SessionControl: e.sessionControl, Memory: e.memory, Clock: e.clock, Web: web, HTTP: e.idp.client(), SlotGIDs: fakeSlotGIDs{gid: os.Getegid()}})
	if err != nil {
		e.t.Fatal(err)
	}
	e.srv = srv
	e.portal = httptest.NewServer(srv.Handler())
	e.t.Cleanup(func() { e.portal.Close(); srv.Close() })
}

func (e *env) withMemory(m slotvm.Memory) {
	e.t.Helper()
	e.portal.Close()
	e.memory = m
	e.start()
}

type browser struct {
	e   *env
	jar *cookiejar.Jar
	c   *http.Client
}

func (e *env) browser() *browser {
	jar, err := cookiejar.New(nil)
	if err != nil {
		e.t.Fatal(err)
	}
	b := &browser{e: e, jar: jar}
	b.c = httpx.ClientFor(httpx.Transport(), 5*time.Second)
	b.c.Jar = jar
	return b
}

func (b *browser) get(rawURL string, header ...string) (*http.Response, string) {
	b.e.t.Helper()
	return b.do(http.MethodGet, rawURL, header...)
}

func (b *browser) do(method, rawURL string, header ...string) (*http.Response, string) {
	return b.doBody(method, rawURL, "", header...)
}

func (b *browser) doBody(method, rawURL, body string, header ...string) (*http.Response, string) {
	b.e.t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		b.e.t.Fatal(err)
	}
	host := u.Host
	target := b.e.portal.URL + u.RequestURI()
	var bodyReader io.Reader
	if body != "" {
		bodyReader = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(b.e.t.Context(), method, target, bodyReader)
	if err != nil {
		b.e.t.Fatal(err)
	}
	req.Host = host
	for _, c := range b.jar.Cookies(&url.URL{Scheme: "http", Host: host, Path: u.Path}) {
		req.AddCookie(c)
	}
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	resp, err := b.c.Transport.RoundTrip(req)
	if err != nil {
		b.e.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	b.jar.SetCookies(&url.URL{Scheme: "http", Host: host, Path: "/"}, resp.Cookies())
	return resp, string(data)
}

func (b *browser) signIn(account string) (*http.Response, string) {
	b.e.t.Helper()
	resp, _ := b.get("http://loft.test/login")
	if resp.StatusCode != http.StatusFound {
		b.e.t.Fatalf("login: %d", resp.StatusCode)
	}
	callback := b.e.idp.authorize(resp.Header.Get("Location"), account)
	return b.get(callback)
}

func (b *browser) enterWorkspace(account string) {
	b.e.t.Helper()
	resp, body := b.signIn(account)
	if resp.StatusCode != http.StatusFound || !strings.HasPrefix(resp.Header.Get("Location"), "http://ws.loft.test/_loftbox/enter?code=") {
		b.e.t.Fatalf("callback: %d %s %s", resp.StatusCode, resp.Header.Get("Location"), body)
	}
	resp, _ = b.get(resp.Header.Get("Location"))
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/" {
		b.e.t.Fatalf("enter: %d %s", resp.StatusCode, resp.Header.Get("Location"))
	}
}

func (b *browser) auth(method string) *http.Response {
	b.e.t.Helper()
	resp, _ := b.get("http://ws.loft.test/auth", "X-Loftbox-Auth-Request", "1", "X-Forwarded-Method", method, "X-Forwarded-Uri", "/", "Accept", "application/json")
	return resp
}

func (b *browser) post(path string) (*http.Response, string) {
	b.e.t.Helper()
	return b.do(http.MethodPost, "http://loft.test"+path, "Origin", "http://loft.test")
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for !cond() {
		select {
		case <-deadline.C:
			t.Fatalf("timed out waiting for %s", what)
		case <-tick.C:
		}
	}
}

func (e *env) tenantID(account string) tenant.ID {
	return tenant.Derive(e.idp.issuer, e.idp.claims[account]["sub"].(string))
}

func (e *env) vmState(b *browser) portal.VMView {
	e.t.Helper()
	_, body := b.get("http://loft.test/api/workspace")
	var v portal.VMView
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		e.t.Fatalf("workspace: %s", body)
	}
	return v
}

func (e *env) running(b *browser, account string) {
	e.t.Helper()
	e.prober.set(e.tenantID(account), true, false)
	if resp, body := b.post("/api/wake"); resp.StatusCode != http.StatusAccepted {
		e.t.Fatalf("wake: %d %s", resp.StatusCode, body)
	}
	eventually(e.t, account+" running", func() bool { return e.vmState(b).State == portal.Running })
}

func (e *env) labelModel(b *browser, id, name, description string) {
	e.t.Helper()
	_, body := b.get("http://loft.test/api/admin/gateway/models")
	var listed []gateway.Model
	if err := json.Unmarshal([]byte(body), &listed); err != nil {
		e.t.Fatalf("models: %s", body)
	}
	i := slices.IndexFunc(listed, func(m gateway.Model) bool { return m.ID == id })
	if i < 0 {
		e.t.Fatalf("no model %s in the catalog: %s", id, body)
	}
	listed[i].Name = name
	listed[i].Description = description
	raw, err := json.Marshal(listed[i])
	if err != nil {
		e.t.Fatal(err)
	}
	resp, body := b.doBody(http.MethodPut, "http://loft.test/api/admin/gateway/prices/"+url.PathEscape(id), string(raw), "Origin", "http://loft.test", "Content-Type", "application/json")
	if resp.StatusCode != http.StatusOK {
		e.t.Fatalf("label %s: %d %s", id, resp.StatusCode, body)
	}
}

func TestSignInProvisionsAndForwardAuthRoutes(t *testing.T) {
	e := newEnv(t, 2)
	b := e.browser()
	b.enterWorkspace("alice")
	alice := e.tenantID("alice")
	if _, err := os.Stat(filepath.Join(e.stateDir, "tenants", string(alice), "state.img")); err != nil {
		t.Fatalf("tenant volume not created: %v", err)
	}
	if resp := b.auth("GET"); resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("auth before wake: %d", resp.StatusCode)
	}
	e.labelModel(b, "stub-completions", "Loft Everyday", "General work")
	resp, _ := b.get("http://ws.loft.test/auth", "X-Loftbox-Auth-Request", "1", "X-Forwarded-Method", "GET", "Accept", "text/html")
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "http://loft.test/wake" {
		t.Fatalf("navigation before wake: %d %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	e.running(b, "alice")
	resp = b.auth("GET")
	if resp.StatusCode != 200 || resp.Header.Get("X-Loftbox-Backend") != "127.0.0.1:13080" || resp.Header.Get("X-Loftbox-Tenant") != string(alice) {
		t.Fatalf("auth: %d %v", resp.StatusCode, resp.Header)
	}
	cfgDir := filepath.Join(e.stateDir, "slots", "0", "config")
	loftdKey, err := os.ReadFile(filepath.Join(cfgDir, "loftd.key"))
	if err != nil || strings.TrimSpace(string(loftdKey)) != resp.Header.Get("X-Loftbox-Key") {
		t.Fatalf("loftd key mismatch: %v", err)
	}
	var ident struct {
		Tenant tenant.ID `json:"tenant"`
		Slot   int       `json:"slot"`
	}
	data, _ := os.ReadFile(filepath.Join(cfgDir, "identity.json"))
	if json.Unmarshal(data, &ident) != nil || ident.Tenant != alice || ident.Slot != 0 {
		t.Fatalf("identity.json %s", data)
	}
	models, _ := os.ReadFile(filepath.Join(cfgDir, "models.json"))
	if !strings.Contains(string(models), `"baseUrl":"http://gateway.internal/v1"`) {
		t.Fatalf("models.json %s", models)
	}
	var shared []struct {
		ID, Name, Description string
	}
	if err := json.Unmarshal(models, &shared); err != nil || len(shared) != 1 || shared[0].Name != "Loft Everyday" || shared[0].Description != "General work" {
		t.Fatalf("models.json lost the admin's model label: %s", models)
	}
	agentsRaw, err := os.ReadFile(filepath.Join(cfgDir, "agents.json"))
	if err != nil {
		t.Fatalf("agents.json: %v", err)
	}
	var agentsDoc struct {
		DefaultAgent string `json:"defaultAgent"`
		Terminal     struct {
			EgressToken string `json:"egressToken"`
		} `json:"terminal"`
		Agents []struct {
			Name        string   `json:"name"`
			SignIn      string   `json:"signIn"`
			SignInHosts []string `json:"signInHosts"`
			EgressToken string   `json:"egressToken"`
		} `json:"agents"`
	}
	if json.Unmarshal(agentsRaw, &agentsDoc) != nil || agentsDoc.DefaultAgent != "loft" || len(agentsDoc.Agents) != 1 || agentsDoc.Agents[0].Name != "loft" {
		t.Fatalf("agents.json %s", agentsRaw)
	}
	idKey := secret.New([]byte("egress-identity-secret"))
	if !idKey.HMAC(string(alice), "loft").EqualString(agentsDoc.Agents[0].EgressToken) {
		t.Fatalf("loft HMAC mismatch in agents.json")
	}
	if !idKey.HMAC(string(alice), "terminal").EqualString(agentsDoc.Terminal.EgressToken) {
		t.Fatalf("terminal HMAC mismatch in agents.json")
	}
	env, _ := os.ReadFile(filepath.Join(cfgDir, "gateway.env"))
	key, ok := strings.CutPrefix(strings.TrimSpace(string(env)), "LOFT_GATEWAY_KEY=")
	if !ok {
		t.Fatalf("gateway.env %q", env)
	}
	req, _ := http.NewRequestWithContext(t.Context(), "GET", e.gwInfer.URL+"/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	gwResp, err := e.gwInfer.Client().Do(req)
	if err != nil || gwResp.StatusCode != 200 {
		t.Fatalf("gateway.env key rejected by the gateway: %v %v", err, gwResp)
	}
	gwResp.Body.Close()
	if resp, _ := b.get("http://ws.loft.test/auth", "X-Forwarded-Method", "GET"); resp.StatusCode != 404 {
		t.Fatalf("auth without the Caddy marker: %d", resp.StatusCode)
	}
	anon := e.browser()
	if resp := anon.auth("GET"); resp.StatusCode != 401 {
		t.Fatalf("anonymous auth: %d", resp.StatusCode)
	}
}

func expectSignInError(t *testing.T, resp *http.Response, code string) {
	t.Helper()
	want := "/?error=" + code
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != want {
		t.Fatalf("sign-in failure: %d %q, want %q", resp.StatusCode, resp.Header.Get("Location"), want)
	}
}

func TestSignInFailuresRedirectToThePage(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	resp, _ := b.get("http://loft.test/login?provider=missing")
	expectSignInError(t, resp, "provider")

	anon := e.browser()
	resp, _ = anon.get("http://loft.test/callback?state=missing")
	expectSignInError(t, resp, "exchange")

	resp, _ = b.get("http://loft.test/login")
	callback := e.idp.authorize(resp.Header.Get("Location"), "alice")
	denied, err := url.Parse(callback)
	if err != nil {
		t.Fatal(err)
	}
	query := denied.Query()
	query.Set("error", "access_denied")
	denied.RawQuery = query.Encode()
	resp, _ = b.get(denied.String())
	expectSignInError(t, resp, "denied")
}

func TestSignInDiscoveryFailureRedirects(t *testing.T) {
	e := newEnv(t, 1, func(pc *portal.ProviderConfig) { pc.Issuer = "http://127.0.0.1:1" })
	resp, _ := e.browser().get("http://loft.test/login?provider=corp")
	expectSignInError(t, resp, "provider")
}

func TestAdmissionAndOIDCChecks(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	resp, _ := b.signIn("mallory")
	expectSignInError(t, resp, "refused")
	resp, _ = b.get("http://loft.test/login")
	callback := e.idp.authorize(resp.Header.Get("Location"), "alice")
	other := e.browser()
	resp, _ = other.get(callback)
	expectSignInError(t, resp, "exchange")
	resp, _ = b.get(callback)
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("callback: %d", resp.StatusCode)
	}
	resp, _ = b.get(callback)
	expectSignInError(t, resp, "exchange")
	e.idp.nonce = "forged"
	resp, _ = e.browser().signIn("alice")
	expectSignInError(t, resp, "exchange")
}

func TestEnterCodeIsSingleUseAndShortLived(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	resp, _ := b.signIn("alice")
	enter := resp.Header.Get("Location")
	thief := e.browser()
	if resp, _ := thief.get(enter); resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/" {
		t.Fatalf("first redeem: %d", resp.StatusCode)
	}
	if resp, _ := b.get(enter); resp.Header.Get("Location") != "http://loft.test/" {
		t.Fatalf("second redeem of the same code: %s", resp.Header.Get("Location"))
	}
	resp, _ = b.get("http://loft.test/")
	late := resp.Header.Get("Location")
	e.clock.Advance(61 * time.Second)
	if resp, _ := b.get(late); resp.Header.Get("Location") != "http://loft.test/" {
		t.Fatalf("expired code redeemed: %s", resp.Header.Get("Location"))
	}
}

func TestSlotsQueueIdleAndPersist(t *testing.T) {
	e := newEnv(t, 1)
	alice, bob := e.browser(), e.browser()
	alice.enterWorkspace("alice")
	bob.enterWorkspace("bob")
	e.running(alice, "alice")
	e.prober.set(e.tenantID("bob"), true, false)
	bob.post("/api/wake")
	if v := e.vmState(bob); v.State != portal.Queued || v.Queue != 1 {
		t.Fatalf("bob %+v", v)
	}
	e.prober.set(e.tenantID("alice"), true, true)
	e.clock.Advance(31 * time.Minute)
	e.srv.Sweep(t.Context())
	if v := e.vmState(alice); v.State != portal.Running {
		t.Fatalf("busy VM was stopped: %+v", v)
	}
	e.prober.set(e.tenantID("alice"), true, false)
	alice.auth("POST")
	e.clock.Advance(29 * time.Minute)
	e.srv.Sweep(t.Context())
	if v := e.vmState(alice); v.State != portal.Running {
		t.Fatalf("recently active VM was stopped: %+v", v)
	}
	e.clock.Advance(2 * time.Minute)
	e.srv.Sweep(t.Context())
	eventually(t, "bob running after alice idles", func() bool { return e.vmState(bob).State == portal.Running })
	if v := e.vmState(alice); v.State != portal.Stopped {
		t.Fatalf("alice %+v", v)
	}
	if _, err := os.Stat(filepath.Join(e.stateDir, "tenants", string(e.tenantID("alice")), "state.img")); err != nil {
		t.Fatal("alice's volume did not survive the slot handoff")
	}
	if target, _ := os.ReadFile(filepath.Join(e.stateDir, "slots", "0", "policy.json")); !strings.Contains(string(target), string(e.tenantID("bob"))) {
		t.Fatalf("slot 0 policy names %s", target)
	}
}

func TestSlotConfigTellsTheGuestItsAccount(t *testing.T) {
	e := newEnv(t, 2)
	alice, bob := e.browser(), e.browser()
	alice.enterWorkspace("alice")
	bob.enterWorkspace("bob")
	e.running(alice, "alice")
	e.running(bob, "bob")
	roles := map[string]string{}
	for slot := range 2 {
		data, err := os.ReadFile(filepath.Join(e.stateDir, "slots", fmt.Sprint(slot), "config", "identity.json"))
		if err != nil {
			t.Fatal(err)
		}
		var id struct {
			Tenant tenant.ID `json:"tenant"`
			Email  string    `json:"email"`
			Name   string    `json:"name"`
			Role   string    `json:"role"`
			Portal string    `json:"portal"`
			Slot   int       `json:"slot"`
		}
		if err := json.Unmarshal(data, &id); err != nil {
			t.Fatal(err)
		}
		if id.Email == "" || id.Name == "" || id.Tenant == tenant.ID("") || id.Portal != "http://loft.test" || id.Slot != slot {
			t.Fatalf("slot %d identity %+v", slot, id)
		}
		roles[id.Email] = id.Role
	}
	if roles["alice@corp.test"] != "admin" || roles["bob@corp.test"] != "user" {
		t.Fatalf("roles %v", roles)
	}
}

func TestReadyTimeoutFailsAndReleases(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	b.post("/api/wake")
	if v := e.vmState(b); v.State != portal.Starting {
		t.Fatalf("state %+v", v)
	}
	for range 130 {
		e.clock.Advance(time.Second)
		if e.vmState(b).State == portal.Failed {
			break
		}
	}
	eventually(t, "failed", func() bool { return e.vmState(b).State == portal.Failed })
	if active, _ := e.units.Active(t.Context(), "microvm@slot-0"); active {
		t.Fatal("failed VM's unit still active")
	}
	if entries, err := os.ReadDir(filepath.Join(e.stateDir, "slots", "0", "config")); err != nil || len(entries) != 0 {
		t.Fatalf("failed VM's slot still holds %v: %v", entries, err)
	}
}

func TestSuspendAndAdminAPI(t *testing.T) {
	e := newEnv(t, 2)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	e.running(user, "bob")
	bob := e.tenantID("bob")
	if resp, _ := user.get("http://loft.test/api/admin/tenants"); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin listed tenants: %d", resp.StatusCode)
	}
	resp, body := admin.get("http://loft.test/api/admin/tenants")
	if resp.StatusCode != 200 || !strings.Contains(body, string(bob)) || !strings.Contains(body, `"budgetUsd":5`) {
		t.Fatalf("tenants: %d %s", resp.StatusCode, body)
	}
	if resp, _ := admin.do(http.MethodPost, "http://loft.test/api/admin/tenants/"+string(bob)+"/suspend"); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin admin POST: %d", resp.StatusCode)
	}
	if resp, body := admin.post("/api/admin/tenants/" + string(bob) + "/suspend"); resp.StatusCode != 200 {
		t.Fatalf("suspend: %d %s", resp.StatusCode, body)
	}
	if active, _ := e.units.Active(t.Context(), "microvm@slot-0"); active {
		t.Fatal("suspend left the VM running")
	}
	if resp := user.auth("GET"); resp.StatusCode != 401 {
		t.Fatalf("suspended tenant still has a workspace session: %d", resp.StatusCode)
	}
	resp, _ = e.browser().signIn("bob")
	expectSignInError(t, resp, "suspended")
	_, body = admin.get("http://loft.test/api/admin/gateway/keys/" + string(bob))
	if !strings.Contains(body, `"disabled":true`) {
		t.Fatalf("gateway key not disabled: %s", body)
	}
	if resp, _ := admin.post("/api/admin/tenants/" + string(bob) + "/resume"); resp.StatusCode != 200 {
		t.Fatalf("resume: %d", resp.StatusCode)
	}
	user = e.browser()
	if resp, _ := user.signIn("bob"); resp.StatusCode != http.StatusFound {
		t.Fatalf("resumed tenant cannot sign in: %d", resp.StatusCode)
	}
	if resp, _ := admin.get("http://loft.test/api/admin/gateway/models"); resp.StatusCode != 200 {
		t.Fatalf("gateway models via admin: %d", resp.StatusCode)
	}
	if resp, body := admin.get("http://loft.test/api/admin/gateway/keys/" + string(bob) + "/models"); resp.StatusCode != 200 {
		t.Fatalf("tenant models via admin: %d %s", resp.StatusCode, body)
	}
	if resp, _ := admin.get("http://loft.test/api/admin/gateway/keys/" + string(bob) + "/nested/models"); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("nested tenant models path: %d", resp.StatusCode)
	}
	if resp, _ := admin.post("/api/admin/gateway/keys/../defaults"); resp.StatusCode == 200 {
		t.Fatal("gateway path traversal accepted")
	}
	if resp, _ := admin.get("http://loft.test/admin/"); resp.StatusCode != 200 {
		t.Fatalf("admin page: %d", resp.StatusCode)
	}
	resp, _ = user.get("http://loft.test/admin/")
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/admin/denied" {
		t.Fatalf("admin page for a user: %d %q, want a redirect to /admin/denied", resp.StatusCode, resp.Header.Get("Location"))
	}
	if resp, body := user.get("http://loft.test/admin/denied"); resp.StatusCode != 200 || !strings.Contains(body, "portal") {
		t.Fatalf("the denial page for a user: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.do(http.MethodDelete, "http://loft.test/api/admin/tenants/"+string(bob), "Origin", "http://loft.test"); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("delete: %d %s", resp.StatusCode, body)
	}
	if _, err := os.Stat(filepath.Join(e.stateDir, "tenants", string(bob))); !os.IsNotExist(err) {
		t.Fatal("deleted tenant's data remains")
	}
}

func TestSessionsExpire(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	e.clock.Advance(8*time.Hour + time.Minute)
	if resp := b.auth("GET"); resp.StatusCode != 401 {
		t.Fatalf("workspace session outlived 8h: %d", resp.StatusCode)
	}
	if resp, _ := b.get("http://loft.test/api/me"); resp.StatusCode != 401 {
		t.Fatalf("portal session outlived 8h: %d", resp.StatusCode)
	}
}

func TestLogoutIsPostOnly(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	if resp, _ := b.get("http://loft.test/logout"); resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET /logout: %d", resp.StatusCode)
	}
	if resp := b.auth("GET"); resp.StatusCode != 200 {
		t.Fatalf("GET /logout ended the session: %d", resp.StatusCode)
	}
	resp, _ := b.post("/logout")
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/?signedout=1" {
		t.Fatalf("POST /logout: %d %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	if resp := b.auth("GET"); resp.StatusCode != 401 {
		t.Fatalf("session survived POST /logout: %d", resp.StatusCode)
	}
}

func TestWorkspaceLogoutIsPostOnlyAndSameOrigin(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	if resp, _ := b.get("http://ws.loft.test/_loftbox/logout"); resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET /_loftbox/logout: %d", resp.StatusCode)
	}
	if resp := b.auth("GET"); resp.StatusCode != 200 {
		t.Fatalf("GET /_loftbox/logout ended the workspace session: %d", resp.StatusCode)
	}
	if resp, _ := b.get("http://loft.test/api/me"); resp.StatusCode != 200 {
		t.Fatalf("GET /_loftbox/logout ended the portal session: %d", resp.StatusCode)
	}
	for _, origin := range []string{"", "http://evil.test"} {
		resp, body := b.doBody(http.MethodPost, "http://ws.loft.test/_loftbox/logout", "", "Origin", origin)
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("cross-origin sign-out from %q: %d %s", origin, resp.StatusCode, body)
		}
	}
	if resp := b.auth("GET"); resp.StatusCode != 200 {
		t.Fatalf("cross-origin sign-out ended the session: %d", resp.StatusCode)
	}
	resp, _ := b.doBody(http.MethodPost, "http://ws.loft.test/_loftbox/logout", "", "Origin", "http://ws.loft.test")
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "http://loft.test/?signedout=1" {
		t.Fatalf("POST /_loftbox/logout: %d %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	if resp := b.auth("GET"); resp.StatusCode != 401 {
		t.Fatalf("workspace session survived sign-out: %d", resp.StatusCode)
	}
	if resp, _ := b.get("http://loft.test/api/me"); resp.StatusCode != 401 {
		t.Fatalf("portal session survived workspace sign-out: %d", resp.StatusCode)
	}
	if resp, body := b.get("http://loft.test/?signedout=1"); resp.StatusCode != http.StatusOK || !strings.Contains(body, "portal") {
		t.Fatalf("signed-out page: %d %s", resp.StatusCode, body)
	}
}

func TestAdminGatewayRefusesDotSegments(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	for _, path := range []string{
		"/api/admin/gateway/prices/%2e%2e",
		"/api/admin/gateway/hosted-tools/%2e%2e%2fkeys",
		"/api/admin/gateway/keys/%2e/models",
	} {
		resp, body := b.doBody(http.MethodPut, "http://loft.test"+path, "", "Origin", "http://loft.test")
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%s: %d %s", path, resp.StatusCode, body)
		}
	}
}

func TestSuspendDisablesTheKeyBeforeItStopsTheVM(t *testing.T) {
	e := newEnv(t, 1)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	e.running(user, "bob")
	bob := e.tenantID("bob")
	e.units.mu.Lock()
	e.units.failStop = true
	e.units.mu.Unlock()
	if resp, body := admin.post("/api/admin/tenants/" + string(bob) + "/suspend"); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("suspend with a stuck VM: %d %s", resp.StatusCode, body)
	}
	_, body := admin.get("http://loft.test/api/admin/gateway/keys/" + string(bob))
	if !strings.Contains(body, `"disabled":true`) {
		t.Fatalf("a stuck VM kept the suspended tenant's gateway key live: %s", body)
	}
}

func TestLogoutEndsOnlyThisBrowsersSessions(t *testing.T) {
	e := newEnv(t, 2)
	first, second := e.browser(), e.browser()
	first.enterWorkspace("alice")
	second.enterWorkspace("alice")
	e.running(first, "alice")
	if resp, _ := first.post("/logout"); resp.StatusCode != http.StatusFound {
		t.Fatalf("logout: %d", resp.StatusCode)
	}
	if resp, _ := first.get("http://loft.test/api/me"); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("the browser that signed out still has a portal session: %d", resp.StatusCode)
	}
	if resp := first.auth("GET"); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("the workspace session opened from that browser survived the sign-out: %d", resp.StatusCode)
	}
	if resp, _ := second.get("http://loft.test/api/me"); resp.StatusCode != http.StatusOK {
		t.Fatalf("signing out in one browser ended the other's portal session: %d", resp.StatusCode)
	}
	if resp := second.auth("GET"); resp.StatusCode != http.StatusOK {
		t.Fatalf("signing out in one browser ended the other's workspace session: %d", resp.StatusCode)
	}
}

func TestWorkspaceLogoutAfterReturningThroughPortal(t *testing.T) {
	e := newEnv(t, 1)
	first, second := e.browser(), e.browser()
	first.enterWorkspace("alice")
	second.enterWorkspace("alice")
	e.running(first, "alice")
	entry, _ := first.get("http://loft.test/")
	first.get(entry.Header.Get("Location"))
	pending, _ := first.get("http://loft.test/")
	resp, _ := first.do(http.MethodPost, "http://ws.loft.test/_loftbox/logout", "Origin", "http://ws.loft.test", "Accept", "text/html")
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Refresh") != "0; url=http://loft.test/?signedout=1" {
		t.Fatalf("workspace sign-out: %d", resp.StatusCode)
	}
	if resp, _ := first.get("http://loft.test/api/me"); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("portal session survived workspace sign-out: %d", resp.StatusCode)
	}
	first.get(pending.Header.Get("Location"))
	if resp := first.auth("GET"); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("outstanding entry code restored session: %d", resp.StatusCode)
	}
	if resp, _ := second.get("http://loft.test/api/me"); resp.StatusCode != http.StatusOK {
		t.Fatalf("other browser lost portal session: %d", resp.StatusCode)
	}
	if resp := second.auth("GET"); resp.StatusCode != http.StatusOK {
		t.Fatalf("other browser lost workspace session: %d", resp.StatusCode)
	}
}

func TestRebuildAfterRestart(t *testing.T) {
	e := newEnv(t, 2)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	stale := filepath.Join(e.stateDir, "slots", "1")
	if err := os.Remove(filepath.Join(stale, "config")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../../tenants/t_aaaaaaaaaaaaaaaa/config", filepath.Join(stale, "config")); err != nil {
		t.Fatal(err)
	}
	e.portal.Close()
	e.srv.Close()
	e.start()
	b2 := e.browser()
	b2.enterWorkspace("alice")
	eventually(t, "running after restart", func() bool { return e.vmState(b2).State == portal.Running })
	if _, err := os.Lstat(filepath.Join(stale, "config")); !os.IsNotExist(err) {
		t.Fatal("stale slot link kept after restart")
	}
	if resp := b2.auth("GET"); resp.StatusCode != 200 || resp.Header.Get("X-Loftbox-Backend") != "127.0.0.1:13080" {
		t.Fatalf("auth after restart: %d", resp.StatusCode)
	}
}

func TestMetricsOnlyOffProxy(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	if resp, body := b.get("http://loft.test/metrics"); resp.StatusCode != 200 || !strings.Contains(body, "loftbox_portal_slots") {
		t.Fatalf("metrics: %d", resp.StatusCode)
	}
	if resp, _ := b.get("http://loft.test/metrics", "X-Forwarded-For", "1.2.3.4"); resp.StatusCode == 200 {
		t.Fatal("metrics served through the proxy")
	}
}

func TestAgentPolicyAdminAndPersistence(t *testing.T) {
	e := newEnv(t, 2)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	aliceID := e.tenantID("alice")

	if resp, _ := user.get("http://loft.test/api/admin/agents"); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin listed agents: %d", resp.StatusCode)
	}
	if resp, body := admin.get("http://loft.test/api/admin/agents"); resp.StatusCode != 200 || !strings.Contains(body, `"defaultAgent":"loft"`) || !strings.Contains(body, `"byok"`) {
		t.Fatalf("list agents: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.doBody(http.MethodPut, "http://loft.test/api/admin/agents/loft", `{"tenants":["`+string(aliceID)+`"],"signIn":"gateway"}`, "Origin", "http://loft.test", "Content-Type", "application/json"); resp.StatusCode != 200 {
		t.Fatalf("put agent policy: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.doBody(http.MethodPut, "http://loft.test/api/admin/agents/byok/tenants/"+string(aliceID), `{"enabled":true,"signIn":"user"}`, "Origin", "http://loft.test", "Content-Type", "application/json"); resp.StatusCode != 200 {
		t.Fatalf("put agent override: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.doBody(http.MethodPut, "http://loft.test/api/admin/gateway/hosted-tools/web_search", `{"priceUsd":0.02}`, "Origin", "http://loft.test", "Content-Type", "application/json"); resp.StatusCode != 200 {
		t.Fatalf("put hosted tool price via admin: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.get("http://loft.test/api/admin/gateway/hosted-tools"); resp.StatusCode != 200 || !strings.Contains(body, `"web_search":0.02`) {
		t.Fatalf("get hosted tools via admin: %d %s", resp.StatusCode, body)
	}

	e.portal.Close()
	e.srv.Close()
	e.start()

	admin2 := e.browser()
	admin2.enterWorkspace("alice")
	user2 := e.browser()
	user2.enterWorkspace("bob")
	e.running(admin2, "alice")
	e.running(user2, "bob")

	aliceAgents, err := os.ReadFile(filepath.Join(e.stateDir, "slots", "0", "config", "agents.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(aliceAgents), `"name":"loft"`) || !strings.Contains(string(aliceAgents), `"name":"byok"`) || !strings.Contains(string(aliceAgents), `"signIn":"user"`) {
		t.Fatalf("alice agents.json after restart: %s", aliceAgents)
	}
	bobAgents, err := os.ReadFile(filepath.Join(e.stateDir, "slots", "1", "config", "agents.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(bobAgents), `"defaultAgent":""`) || !strings.Contains(string(bobAgents), `"agents":[]`) {
		t.Fatalf("bob agents.json after policy edit: %s", bobAgents)
	}
	if resp, _ := admin2.do(http.MethodDelete, "http://loft.test/api/admin/agents/byok/tenants/"+string(aliceID), "Origin", "http://loft.test"); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("delete agent override: %d", resp.StatusCode)
	}
}

func TestTenantDirectoryHoldsNoCredential(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	root := filepath.Join(e.stateDir, "tenants", string(e.tenantID("alice")))
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if d.Name() == "gateway.env" || d.Name() == "loftd.key" {
			t.Fatalf("%s holds %s: a credential belongs to the slot, not to the tenant", path, d.Name())
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if bytes.Contains(data, []byte("LOFT_GATEWAY_KEY=")) {
			t.Fatalf("%s holds the tenant's gateway key", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestStoppedTenantClearsTheSlotShare(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	id := e.tenantID("alice")
	share := filepath.Join(e.stateDir, "slots", "0", "config")
	policy := filepath.Join(e.stateDir, "slots", "0", "policy.json")
	read := func(name string) string {
		data, err := os.ReadFile(filepath.Join(share, name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return string(data)
	}
	firstKey := read("loftd.key")
	if read("gateway.env") == "" {
		t.Fatal("gateway.env is empty")
	}
	for _, name := range []string{"loftd.key", "gateway.env"} {
		info, err := os.Stat(filepath.Join(share, name))
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o640 {
			t.Fatalf("%s is %o: the setgid share gives it to the slot's group at 0640", name, perm)
		}
	}
	if info, err := os.Stat(share); err != nil || info.Mode().Perm() != 0o770 {
		t.Fatalf("share directory is not 0770: %v", err)
	}
	if data, err := os.ReadFile(policy); err != nil || !strings.Contains(string(data), string(id)) {
		t.Fatalf("slot policy: %v %s", err, data)
	}
	if resp, body := b.post("/api/admin/tenants/" + string(id) + "/stop"); resp.StatusCode != http.StatusOK {
		t.Fatalf("stop: %d %s", resp.StatusCode, body)
	}
	if entries, err := os.ReadDir(share); err != nil || len(entries) != 0 {
		t.Fatalf("slot share after the stop holds %v: %v", entries, err)
	}
	if _, err := os.Stat(policy); !os.IsNotExist(err) {
		t.Fatalf("policy.json survived the stop: %v", err)
	}
	e.running(b, "alice")
	if read("loftd.key") == firstKey {
		t.Fatal("loftd.key was not rotated when the tenant woke again")
	}
	if read("gateway.env") == "" {
		t.Fatal("gateway.env was not written again")
	}
}

func TestBindRefusesAShareDirectoryItDoesNotOwn(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	share := filepath.Join(e.stateDir, "slots", "0", "config")
	if err := os.Chmod(share, 0o755); err != nil {
		t.Fatal(err)
	}
	e.prober.set(e.tenantID("alice"), true, false)
	if resp, body := b.post("/api/wake"); resp.StatusCode != http.StatusAccepted {
		t.Fatalf("wake: %d %s", resp.StatusCode, body)
	}
	eventually(t, "a refused bind", func() bool { return e.vmState(b).State == portal.Failed })
	if reason := e.vmState(b).Reason; !strings.Contains(reason, "0770") {
		t.Fatalf("refusal reason: %q", reason)
	}
	if entries, err := os.ReadDir(share); err != nil || len(entries) != 0 {
		t.Fatalf("a refused bind wrote %v into the share: %v", entries, err)
	}
}

func TestIdleTracksLastInputFromStatus(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	e.running(b, "alice")
	aliceID := e.tenantID("alice")
	e.clock.Advance(29 * time.Minute)
	e.prober.setLastInput(aliceID, e.clock.Now().Unix())
	e.srv.Sweep(t.Context())
	e.clock.Advance(2 * time.Minute)
	e.srv.Sweep(t.Context())
	if v := e.vmState(b); v.State != portal.Running {
		t.Fatalf("VM stopped despite recent LastInput from /status: %+v", v)
	}
	e.clock.Advance(29 * time.Minute)
	e.srv.Sweep(t.Context())
	if v := e.vmState(b); v.State != portal.Stopped {
		t.Fatalf("VM did not stop after idle timeout: %+v", v)
	}
}

func TestAdminGatewayPricesAcceptASlashedModelID(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	price := `{"provider":"stub","api":"openai-completions","baseUrl":"http://127.0.0.1:1/v1","cost":{"input":1,"output":2,"cacheRead":0.1,"cacheWrite":1.25},"contextWindow":100,"maxTokens":10,"name":"Sonnet Everyday","description":"General work"}`
	resp, body := b.doBody(http.MethodPut, "http://loft.test/api/admin/gateway/prices/anthropic%2Fclaude-sonnet-4-5", price, "Origin", "http://loft.test", "Content-Type", "application/json")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("price a model id with a slash: %d %s", resp.StatusCode, body)
	}
	resp, body = b.get("http://loft.test/api/admin/gateway/models")
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"id":"anthropic/claude-sonnet-4-5"`) || !strings.Contains(body, `"name":"Sonnet Everyday"`) || !strings.Contains(body, `"description":"General work"`) {
		t.Fatalf("the catalog did not keep the slashed model's label: %d %s", resp.StatusCode, body)
	}
	long, err := json.Marshal(map[string]any{
		"provider": "stub", "api": "openai-completions", "baseUrl": "http://127.0.0.1:1/v1",
		"cost":          map[string]any{"input": 1, "output": 2, "cacheRead": 0.1, "cacheWrite": 1.25},
		"contextWindow": 100, "maxTokens": 10, "name": strings.Repeat("n", 61),
	})
	if err != nil {
		t.Fatal(err)
	}
	resp, body = b.doBody(http.MethodPut, "http://loft.test/api/admin/gateway/prices/anthropic%2Fclaude-sonnet-4-5", string(long), "Origin", "http://loft.test", "Content-Type", "application/json")
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("an overlong model name through the proxy: %d %s", resp.StatusCode, body)
	}
	resp, body = b.doBody(http.MethodDelete, "http://loft.test/api/admin/gateway/prices/anthropic%2Fclaude-sonnet-4-5", "", "Origin", "http://loft.test")
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("unprice a model id with a slash: %d %s", resp.StatusCode, body)
	}
	resp, body = b.get("http://loft.test/api/admin/gateway/models")
	if strings.Contains(body, "anthropic/claude-sonnet-4-5") {
		t.Fatalf("deleted price is still in the catalog: %d %s", resp.StatusCode, body)
	}
}

func TestAdminGatewayRefusesExtraSegmentsOutsidePrices(t *testing.T) {
	e := newEnv(t, 1)
	b := e.browser()
	b.enterWorkspace("alice")
	alice := string(e.tenantID("alice"))
	for _, c := range []struct {
		method     string
		path       string
		body, want string
	}{
		{http.MethodPut, "/api/admin/gateway/prices/", `{}`, ""},
		{http.MethodPut, "/api/admin/gateway/prices/a%2F%2Fb", `{}`, ""},
		{http.MethodPut, "/api/admin/gateway/prices/a/b/", `{}`, ""},
		{http.MethodPut, "/api/admin/gateway/models/extra", `{}`, ""},
		{http.MethodPut, "/api/admin/gateway/hosted-tools/web_search/extra", `{"priceUsd":0.02}`, ""},
		{http.MethodPut, "/api/admin/gateway/hosted-tools/web%2Fsearch", `{"priceUsd":0.02}`, ""},
		{http.MethodPut, "/api/admin/gateway/keys/" + alice + "/extra", `{}`, ""},
		{http.MethodGet, "/api/admin/gateway/keys/" + alice + "/extra", "", ""},
		{http.MethodPut, "/api/admin/gateway/defaults/extra", `{}`, ""},
	} {
		resp, body := b.doBody(c.method, "http://loft.test"+c.path, c.body, "Origin", "http://loft.test", "Content-Type", "application/json")
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%s %s: %d %s", c.method, c.path, resp.StatusCode, body)
		}
	}
	resp, body := b.doBody(http.MethodPut, "http://loft.test/api/admin/gateway/hosted-tools/web_search", `{"priceUsd":0.02}`, "Origin", "http://loft.test", "Content-Type", "application/json")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("a single-segment hosted tool price: %d %s", resp.StatusCode, body)
	}
}
