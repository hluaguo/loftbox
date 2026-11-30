package portal

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"html"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"loftbox/internal/host/slotvm"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/metrics"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

const (
	portalCookie   = "loftbox_session"
	workspaceCook  = "loftbox_ws"
	oidcCookie     = "loftbox_oidc"
	authMarker     = "X-Loftbox-Auth-Request"
	enterCodeTTL   = 60 * time.Second
	pendingTTL     = 10 * time.Minute
	kindPortal     = "portal"
	kindWorkspace  = "workspace"
	maxPendingSize = 10000
)

type Deps struct {
	Units          Units
	Imager         Imager
	Prober         StatusProber
	SessionControl SessionControl
	Memory         slotvm.Memory
	SlotGIDs       SlotGIDs
	Clock          clock.Clock
	Log            *slog.Logger
	HTTP           *http.Client
	Web            fs.FS
	PollEvery      time.Duration
	SecretsDir     string
}

type Server struct {
	cfg       Config
	store     *store
	mgr       *manager
	gateway   *gatewayClient
	providers map[string]*oidcProvider
	clock     clock.Clock
	log       *slog.Logger
	web       fs.FS
	metrics   *metrics.Registry
	secure    bool
	wsHost    string
	pubHost   string

	pendingMu        sync.Mutex
	pending          map[string]pendingEntry
	backupDownloadMu sync.Mutex
	backupDownloads  map[string]backupDownload
}

type pendingEntry struct {
	login   pendingLogin
	expires time.Time
}

func New(ctx context.Context, cfg Config, deps Deps) (*Server, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	if deps.Clock == nil {
		deps.Clock = clock.Real{}
	}
	if deps.Log == nil {
		deps.Log = slog.New(slog.DiscardHandler)
	}
	if deps.HTTP == nil {
		deps.HTTP = httpx.Client(30 * time.Second)
	}
	if deps.PollEvery == 0 {
		deps.PollEvery = time.Second
	}
	if deps.Memory == nil {
		deps.Memory = slotvm.ProcMeminfo{}
	}
	if deps.SlotGIDs == nil {
		deps.SlotGIDs = etcSlotGIDs{}
	}
	token, err := secret.ReadFile(cfg.GatewayAdminTokenFile)
	if err != nil {
		return nil, fmt.Errorf("gateway admin token: %w", err)
	}
	egressKey, err := secret.ReadFile(cfg.EgressIdentityKeyFile)
	if err != nil {
		return nil, fmt.Errorf("egress identity key: %w", err)
	}
	st, err := openStore(ctx, cfg.DB)
	if err != nil {
		return nil, err
	}
	for name, agent := range cfg.Agents {
		if err := st.seedAgentPolicy(ctx, name, agent.Policy); err != nil {
			st.close()
			return nil, err
		}
	}
	pub, _ := url.Parse(cfg.PublicURL)
	ws, _ := url.Parse(cfg.WorkspaceURL)
	reg := &metrics.Registry{}
	s := &Server{
		cfg:             cfg,
		store:           st,
		gateway:         &gatewayClient{base: strings.TrimRight(cfg.GatewayControl, "/"), token: token, client: deps.HTTP},
		providers:       map[string]*oidcProvider{},
		clock:           deps.Clock,
		log:             deps.Log,
		web:             deps.Web,
		metrics:         reg,
		secure:          pub.Scheme == "https",
		pubHost:         pub.Host,
		wsHost:          ws.Host,
		pending:         map[string]pendingEntry{},
		backupDownloads: map[string]backupDownload{},
	}
	for name, pc := range cfg.Providers {
		sec, err := secret.ReadFile(pc.ClientSecretFile)
		if err != nil {
			st.close()
			return nil, fmt.Errorf("provider %s client secret: %w", name, err)
		}
		s.providers[name] = &oidcProvider{name: name, cfg: pc, secret: sec, client: deps.HTTP, redirect: cfg.PublicURL + "/callback"}
	}
	s.mgr = &manager{
		capacity:        cfg.Capacity,
		vms:             map[tenant.ID]*vm{},
		slots:           map[addr.Slot]tenant.ID{},
		layout:          layout{root: cfg.StateDir},
		slotGIDs:        deps.SlotGIDs,
		units:           deps.Units,
		imager:          deps.Imager,
		prober:          deps.Prober,
		sessionControl:  deps.SessionControl,
		gateway:         s.gateway,
		store:           st,
		clock:           deps.Clock,
		log:             deps.Log,
		stateMiB:        cfg.StateMiB,
		memMiB:          cfg.MemMiB,
		slotOverheadMiB: cfg.SlotOverheadMiB,
		memory:          deps.Memory,
		idleTimeout:     cfg.IdleTimeout.Duration,
		readyTimeout:    cfg.ReadyTimeout.Duration,
		pollEvery:       deps.PollEvery,
		egressIdentity:  egressKey,
		portalURL:       cfg.PublicURL,
		defaultAgent:    cfg.DefaultAgent,
		agents:          cfg.Agents,
		slotGauge:       reg.Gauge("loftbox_portal_slots", "Slots by state.", "state"),
		wakeTime:        reg.Counter("loftbox_portal_wake_seconds_total", "Summed time from bind to loftd ready."),
		failures:        reg.Counter("loftbox_portal_vm_failures_total", "VMs that failed to become ready or to bind."),
		memoryRefusals:  reg.Counter("loftbox_portal_wake_memory_refusals_total", "Wakes left queued because the host had too little memory free."),
	}
	if err := s.mgr.rebuild(ctx); err != nil {
		st.close()
		return nil, fmt.Errorf("rebuild slots: %w", err)
	}
	return s, nil
}

func (s *Server) Close() error { return s.store.close() }

func (s *Server) Sweep(ctx context.Context) { s.mgr.sweep(ctx) }

func (s *Server) Run(ctx context.Context, sweepEvery time.Duration) {
	go s.mgr.run(ctx, sweepEvery)
	for {
		if err := clock.Wait(ctx, s.clock, time.Hour); err != nil {
			return
		}
		if err := s.store.prune(ctx, s.clock.Now()); err != nil {
			s.log.Error("prune", "err", err)
		}
	}
}

func newToken(src io.Reader) (string, error) {
	b := make([]byte, 32)
	if _, err := io.ReadFull(src, b); err != nil {
		return "", fmt.Errorf("session token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func newPending(provider string) (string, pendingLogin, error) {
	state, err := newToken(rand.Reader)
	if err != nil {
		return "", pendingLogin{}, err
	}
	nonce, err := newToken(rand.Reader)
	if err != nil {
		return "", pendingLogin{}, err
	}
	verifier, err := newToken(rand.Reader)
	if err != nil {
		return "", pendingLogin{}, err
	}
	return state, pendingLogin{provider: provider, nonce: nonce, verifier: verifier}, nil
}

func hashToken(tok string) string { return secret.New([]byte(tok)).Hash() }

func (s *Server) Handler() http.Handler {
	portal := http.NewServeMux()
	portal.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	portal.HandleFunc("GET /login", s.login)
	portal.HandleFunc("GET /callback", s.callback)
	portal.HandleFunc("POST /logout", s.logout)
	portal.HandleFunc("GET /api/providers", s.listProviders)
	portal.HandleFunc("GET /api/me", s.withSession(s.me))
	portal.HandleFunc("GET /api/workspace", s.withSession(s.workspaceState))
	portal.HandleFunc("POST /api/wake", s.withSession(s.wake))
	portal.HandleFunc("GET /api/admin/tenants", s.withAdmin(s.adminTenants))
	portal.HandleFunc("POST /api/admin/tenants/{tenant}/{action}", s.withAdmin(s.adminTenantAction))
	portal.HandleFunc("DELETE /api/admin/tenants/{tenant}", s.withAdmin(s.adminDeleteTenant))
	portal.HandleFunc("GET /api/admin/agents", s.withAdmin(s.adminAgents))
	portal.HandleFunc("PUT /api/admin/agents/{agent}", s.withAdmin(s.adminPutAgent))
	portal.HandleFunc("PUT /api/admin/agents/{agent}/tenants/{tenant}", s.withAdmin(s.adminPutAgentOverride))
	portal.HandleFunc("DELETE /api/admin/agents/{agent}/tenants/{tenant}", s.withAdmin(s.adminDeleteAgentOverride))
	portal.HandleFunc("GET /api/admin/agent-sessions/{tenant}", s.withAdmin(s.adminSessionInventory))
	portal.HandleFunc("POST /api/admin/agent-sessions/{tenant}/backup", s.withAdmin(s.adminSessionBackup))
	portal.HandleFunc("POST /api/admin/agent-sessions/{tenant}/{id}/cancel", s.withAdmin(s.adminSessionCancel))
	portal.HandleFunc("POST /api/admin/agent-sessions/{tenant}/backup/{id}/download", s.withAdmin(s.adminSessionBackupLink))
	portal.HandleFunc("GET /api/admin/events", s.withAdmin(s.adminEvents))
	portal.HandleFunc("GET /api/admin/egress-audit", s.withAdmin(s.adminEgressAudit))
	portal.HandleFunc("/api/admin/gateway/{path...}", s.withAdmin(s.adminGateway))
	portal.HandleFunc("GET /admin/", s.adminPage)
	portal.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/admin/", http.StatusFound) })
	portal.HandleFunc("GET /wake", s.app("portal"))
	portal.HandleFunc("GET /admin/denied", s.app("portal"))
	portal.HandleFunc("GET /assets/", s.assets)
	portal.HandleFunc("GET /{$}", s.home)

	workspace := http.NewServeMux()
	workspace.HandleFunc("GET /_loftbox/enter", s.enter)
	workspace.HandleFunc("POST /_loftbox/logout", s.workspaceLogout)
	workspace.HandleFunc("GET /_loftbox/session-backup", s.downloadSessionBackup)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch {
		case r.URL.Path == "/auth":
			s.forwardAuth(w, r)
		case r.URL.Path == "/metrics" && r.Header.Get("X-Forwarded-For") == "":
			s.metrics.Handler().ServeHTTP(w, r)
		case r.Host == s.wsHost:
			workspace.ServeHTTP(w, r)
		default:
			w.Header().Set("X-Frame-Options", "DENY")
			if r.Method != http.MethodGet && r.Method != http.MethodHead && !sameOrigin(r, s.cfg.PublicURL) {
				httpx.Error(w, http.StatusForbidden, "cross-origin request refused")
				return
			}
			portal.ServeHTTP(w, r)
		}
	})
}

func sameOrigin(r *http.Request, base string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		origin = r.Header.Get("Referer")
	}
	return origin == base || strings.HasPrefix(origin, base+"/")
}

func (s *Server) cookie(name, value string, expires time.Time, path string) *http.Cookie {
	c := &http.Cookie{Name: name, Value: value, Path: path, HttpOnly: true, Secure: s.secure, SameSite: http.SameSiteLaxMode}
	if expires.IsZero() {
		c.MaxAge = -1
	} else {
		c.Expires = expires
	}
	return c
}

func (s *Server) session(r *http.Request, name, kind string) (Session, string, bool) {
	c, err := r.Cookie(name)
	if err != nil || c.Value == "" {
		return Session{}, "", false
	}
	hash := hashToken(c.Value)
	sess, err := s.store.session(r.Context(), hash, kind, s.clock.Now())
	if err != nil {
		return Session{}, "", false
	}
	return sess, hash, true
}

type sessionHandler func(w http.ResponseWriter, r *http.Request, sess Session)

func (s *Server) withSession(h sessionHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sess, _, ok := s.session(r, portalCookie, kindPortal)
		if !ok {
			httpx.Error(w, http.StatusUnauthorized, "sign in first")
			return
		}
		h(w, r, sess)
	}
}

func (s *Server) withAdmin(h sessionHandler) http.HandlerFunc {
	return s.withSession(func(w http.ResponseWriter, r *http.Request, sess Session) {
		if sess.Role != RoleAdmin {
			httpx.Error(w, http.StatusForbidden, "admin only")
			return
		}
		h(w, r, sess)
	})
}

type providerView struct {
	Name   string `json:"name"`
	Preset Preset `json:"preset"`
}

func (s *Server) listProviders(w http.ResponseWriter, _ *http.Request) {
	out := []providerView{}
	for name, p := range s.providers {
		out = append(out, providerView{Name: name, Preset: p.cfg.Preset})
	}
	slices.SortFunc(out, func(a, b providerView) int { return strings.Compare(a.Name, b.Name) })
	httpx.WriteJSON(w, http.StatusOK, out)
}

func signInError(w http.ResponseWriter, r *http.Request, code string) {
	http.Redirect(w, r, "/?error="+url.QueryEscape(code), http.StatusFound)
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("provider")
	if name == "" && len(s.providers) == 1 {
		for only := range s.providers {
			name = only
		}
	}
	p, ok := s.providers[name]
	if !ok {
		if name == "" {
			http.Redirect(w, r, "/", http.StatusFound)
			return
		}
		signInError(w, r, "provider")
		return
	}
	state, login, err := newPending(name)
	if err != nil {
		s.log.Error("sign-in token", "err", err)
		http.Error(w, "sign-in unavailable", http.StatusInternalServerError)
		return
	}
	target, err := p.authURL(r.Context(), state, login)
	if err != nil {
		s.log.Error("oidc discovery", "provider", name, "err", err)
		signInError(w, r, "provider")
		return
	}
	now := s.clock.Now()
	s.pendingMu.Lock()
	for k, v := range s.pending {
		if now.After(v.expires) {
			delete(s.pending, k)
		}
	}
	if len(s.pending) >= maxPendingSize {
		s.pendingMu.Unlock()
		signInError(w, r, "busy")
		return
	}
	s.pending[state] = pendingEntry{login: login, expires: now.Add(pendingTTL)}
	s.pendingMu.Unlock()
	http.SetCookie(w, s.cookie(oidcCookie, state, now.Add(pendingTTL), "/callback"))
	http.Redirect(w, r, target, http.StatusFound)
}

func (s *Server) takePending(state string) (pendingLogin, bool) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	e, ok := s.pending[state]
	delete(s.pending, state)
	if !ok || s.clock.Now().After(e.expires) {
		return pendingLogin{}, false
	}
	return e.login, true
}

func (s *Server) callback(w http.ResponseWriter, r *http.Request) {
	state := r.URL.Query().Get("state")
	c, err := r.Cookie(oidcCookie)
	http.SetCookie(w, s.cookie(oidcCookie, "", time.Time{}, "/callback"))
	if err != nil || state == "" || c.Value != state {
		signInError(w, r, "exchange")
		return
	}
	login, ok := s.takePending(state)
	if !ok {
		signInError(w, r, "exchange")
		return
	}
	if e := r.URL.Query().Get("error"); e != "" {
		signInError(w, r, "denied")
		return
	}
	p := s.providers[login.provider]
	raw, err := p.exchange(r.Context(), r.URL.Query().Get("code"), login)
	if err != nil {
		s.log.Warn("oidc exchange", "provider", login.provider, "err", err)
		signInError(w, r, "exchange")
		return
	}
	id, err := parseIdentity(raw, p.cfg.GroupsClaim)
	if err != nil {
		signInError(w, r, "exchange")
		return
	}
	role, err := p.cfg.admit(id)
	if err != nil {
		s.log.Info("admission refused", "provider", login.provider, "err", err)
		signInError(w, r, "refused")
		return
	}
	t, err := s.provision(r.Context(), p, id, role)
	if err != nil {
		s.log.Error("provision", "err", err)
		signInError(w, r, "setup")
		return
	}
	if t.Suspended {
		signInError(w, r, "suspended")
		return
	}
	now := s.clock.Now()
	tok, err := newToken(rand.Reader)
	if err != nil {
		s.log.Error("session token", "err", err)
		http.Error(w, "could not start a session", http.StatusInternalServerError)
		return
	}
	expires := now.Add(s.cfg.SessionTTL.Duration)
	if err := s.store.putSession(r.Context(), hashToken(tok), Session{Kind: kindPortal, Tenant: t.ID, Role: t.Role, Expires: expires}); err != nil {
		signInError(w, r, "setup")
		return
	}
	http.SetCookie(w, s.cookie(portalCookie, tok, expires, "/"))
	s.redirectToWorkspace(w, r, Session{Tenant: t.ID, Role: t.Role, Expires: expires}, hashToken(tok))
}

func (s *Server) provision(ctx context.Context, p *oidcProvider, id identity, role Role) (Tenant, error) {
	now := s.clock.Now()
	name := id.Name
	if name == "" {
		name = id.Email
	}
	t, created, err := s.store.upsertTenant(ctx, Tenant{
		ID: tenant.Derive(p.cfg.issuer(), id.Subject), Issuer: p.cfg.issuer(), Subject: id.Subject, Provider: p.name,
		Email: id.Email, Name: name, Role: role, Created: now, LastSeen: now,
	})
	if err != nil {
		return Tenant{}, err
	}
	if created {
		if err := s.mgr.layout.ensureTenant(ctx, t.ID, s.mgr.imager, s.cfg.StateMiB); err != nil {
			return Tenant{}, err
		}
		if _, err := s.gateway.issueKey(ctx, t.ID); err != nil {
			return Tenant{}, err
		}
		s.mgr.record(ctx, t.ID, "created", p.name)
	}
	return t, nil
}

func (s *Server) redirectToWorkspace(w http.ResponseWriter, r *http.Request, sess Session, portalHash string) {
	code, err := newToken(rand.Reader)
	if err != nil {
		s.log.Error("enter code", "err", err)
		http.Error(w, "could not open your workspace", http.StatusInternalServerError)
		return
	}
	now := s.clock.Now()
	if err := s.store.putEnterCode(r.Context(), hashToken(code), portalHash, sess.Tenant, sess.Expires, now.Add(enterCodeTTL)); err != nil {
		http.Error(w, "could not open your workspace", http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, s.cfg.WorkspaceURL+"/_loftbox/enter?code="+url.QueryEscape(code), http.StatusFound)
}

func (s *Server) enter(w http.ResponseWriter, r *http.Request) {
	code := r.URL.Query().Get("code")
	if code == "" {
		http.Redirect(w, r, s.cfg.PublicURL+"/", http.StatusFound)
		return
	}
	tok, err := newToken(rand.Reader)
	if err != nil {
		s.log.Error("workspace session token", "err", err)
		http.Error(w, "could not start a session", http.StatusInternalServerError)
		return
	}
	expires, err := s.store.redeemEnterCode(r.Context(), hashToken(code), hashToken(tok), s.clock.Now())
	if err != nil {
		http.Redirect(w, r, s.cfg.PublicURL+"/", http.StatusFound)
		return
	}
	http.SetCookie(w, s.cookie(workspaceCook, tok, expires, "/"))
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, "/", http.StatusFound)
}

func (s *Server) workspaceLogout(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r, s.cfg.WorkspaceURL) {
		httpx.Error(w, http.StatusForbidden, "cross-origin request refused")
		return
	}
	if _, hash, ok := s.session(r, workspaceCook, kindWorkspace); ok {
		if err := s.store.endBrowserSessions(r.Context(), hash); err != nil {
			s.log.Error("end browser sessions", "err", err)
			http.Error(w, "could not sign out", http.StatusInternalServerError)
			return
		}
	}
	http.SetCookie(w, s.cookie(workspaceCook, "", time.Time{}, "/"))
	destination := s.cfg.PublicURL + "/?signedout=1"
	if strings.Contains(r.Header.Get("Accept"), "text/html") {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Refresh", "0; url="+destination)
		fmt.Fprintf(w, `<!doctype html><title>Signed out</title><a href="%s">Continue to sign in</a>`, html.EscapeString(destination))
		return
	}
	http.Redirect(w, r, destination, http.StatusSeeOther)
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if _, hash, ok := s.session(r, portalCookie, kindPortal); ok {
		if err := s.store.endBrowserSessions(r.Context(), hash); err != nil {
			s.log.Error("end browser sessions", "err", err)
			http.Error(w, "could not sign out", http.StatusInternalServerError)
			return
		}
	}
	http.SetCookie(w, s.cookie(portalCookie, "", time.Time{}, "/"))
	http.Redirect(w, r, "/?signedout=1", http.StatusFound)
}

func wantsHTML(r *http.Request) bool {
	return r.Header.Get("X-Forwarded-Method") == http.MethodGet && strings.Contains(r.Header.Get("Accept"), "text/html")
}

func mutating(method string) bool {
	return method != "" && method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
}

func (s *Server) forwardAuth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Header.Get(authMarker) != "1" {
		http.NotFound(w, r)
		return
	}
	sess, _, ok := s.session(r, workspaceCook, kindWorkspace)
	if !ok {
		if wantsHTML(r) {
			http.Redirect(w, r, s.cfg.PublicURL+"/login", http.StatusFound)
			return
		}
		httpx.Error(w, http.StatusUnauthorized, "sign in first")
		return
	}
	slot, key, running := s.mgr.backend(sess.Tenant)
	if !running {
		if wantsHTML(r) {
			http.Redirect(w, r, s.cfg.PublicURL+"/wake", http.StatusFound)
			return
		}
		httpx.WriteJSON(w, http.StatusServiceUnavailable, s.mgr.view(sess.Tenant))
		return
	}
	uri := r.Header.Get("X-Forwarded-Uri")
	if mutating(r.Header.Get("X-Forwarded-Method")) || strings.HasPrefix(uri, "/desktop/ws") && strings.Contains(uri, "control=1") {
		s.mgr.touch(sess.Tenant)
		_ = s.store.touch(r.Context(), sess.Tenant, s.clock.Now())
	}
	w.Header().Set("X-Loftbox-Backend", slot.HostFwd().String())
	w.Header().Set("X-Loftbox-Tenant", string(sess.Tenant))
	key.SetHeader(w.Header(), "X-Loftbox-Key", "")
	w.WriteHeader(http.StatusOK)
}

type meView struct {
	Tenant tenant.ID `json:"tenant"`
	Email  string    `json:"email"`
	Name   string    `json:"name"`
	Role   Role      `json:"role"`
}

func (s *Server) me(w http.ResponseWriter, r *http.Request, sess Session) {
	t, err := s.store.tenant(r.Context(), sess.Tenant)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "tenant not found")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, meView{Tenant: t.ID, Email: t.Email, Name: t.Name, Role: sess.Role})
}

type workspaceView struct {
	VMView
	EnterURL string `json:"enterUrl,omitempty"`
}

func (s *Server) workspaceState(w http.ResponseWriter, r *http.Request, sess Session) {
	view := workspaceView{VMView: s.mgr.view(sess.Tenant)}
	if view.State == Running {
		view.EnterURL = s.cfg.PublicURL + "/"
	}
	httpx.WriteJSON(w, http.StatusOK, view)
}

func (s *Server) wake(w http.ResponseWriter, r *http.Request, sess Session) {
	t, err := s.store.tenant(r.Context(), sess.Tenant)
	if err != nil || t.Suspended {
		httpx.Error(w, http.StatusForbidden, "workspace unavailable")
		return
	}
	httpx.WriteJSON(w, http.StatusAccepted, s.mgr.wake(r.Context(), t))
}

func (s *Server) home(w http.ResponseWriter, r *http.Request) {
	if sess, hash, ok := s.session(r, portalCookie, kindPortal); ok && r.URL.Query().Get("signedout") == "" {
		s.redirectToWorkspace(w, r, sess, hash)
		return
	}
	s.app("portal")(w, r)
}

func (s *Server) adminPage(w http.ResponseWriter, r *http.Request) {
	sess, _, ok := s.session(r, portalCookie, kindPortal)
	switch {
	case !ok:
		http.Redirect(w, r, "/login", http.StatusFound)
	case sess.Role != RoleAdmin:
		http.Redirect(w, r, "/admin/denied", http.StatusFound)
	default:
		s.app("admin")(w, r)
	}
}

func (s *Server) app(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := fs.ReadFile(s.web, name+"/index.html")
		if err != nil {
			http.Error(w, "web app not built", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		_, _ = w.Write(data)
	}
}

func (s *Server) assets(w http.ResponseWriter, r *http.Request) {
	rel := strings.TrimPrefix(r.URL.Path, "/")
	if strings.Contains(rel, "..") {
		http.NotFound(w, r)
		return
	}
	for _, app := range []string{"portal", "admin"} {
		if f, err := fs.Stat(s.web, filepath.Join(app, rel)); err == nil && !f.IsDir() {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			http.ServeFileFS(w, r, s.web, filepath.Join(app, rel))
			return
		}
	}
	http.NotFound(w, r)
}
