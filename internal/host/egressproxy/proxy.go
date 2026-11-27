package egressproxy

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/metrics"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

const identityGuest = "guest"

var blocked = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("::/128"),
	netip.MustParsePrefix("::1/128"),
	netip.MustParsePrefix("fc00::/7"),
	netip.MustParsePrefix("fe80::/10"),
	netip.MustParsePrefix("ff00::/8"),
	netip.MustParsePrefix("64:ff9b::/96"),
}

var allowedPorts = map[int]bool{80: true, 443: true}

type Resolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

type Dialer interface {
	DialContext(ctx context.Context, network, address string) (net.Conn, error)
}

type AgentBinding struct {
	SignIn      string
	SignInHosts []string
}

type SlotBinding struct {
	Tenant tenant.ID
	Agents map[string]AgentBinding
}

type Event struct {
	TS        time.Time `json:"ts"`
	Tenant    tenant.ID `json:"tenant"`
	Identity  string    `json:"identity"`
	Method    string    `json:"method"`
	Host      string    `json:"host"`
	Port      int       `json:"port"`
	Action    string    `json:"action"`
	Reason    string    `json:"reason,omitempty"`
	BytesUp   int64     `json:"bytes_up"`
	BytesDown int64     `json:"bytes_down"`
}

type Config struct {
	Policy      PolicySource
	Tenants     func(addr.Slot) (tenant.ID, bool)
	Slots       func(addr.Slot) (SlotBinding, bool)
	IdentityKey secret.Value
	Audit       io.Writer
	Resolver    Resolver
	Dialer      Dialer
	HostAddrs   func() []netip.Addr
	Clock       clock.Clock
	Log         *slog.Logger
	Metrics     *metrics.Registry
	HelloWait   time.Duration
	AllowLocal  bool
	DefaultSlot *addr.Slot
}

type Proxy struct {
	cfg       Config
	auditMu   sync.Mutex
	decisions metrics.Vec
}

func New(cfg Config) *Proxy {
	if cfg.Clock == nil {
		cfg.Clock = clock.Real{}
	}
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.DiscardHandler)
	}
	if cfg.HelloWait == 0 {
		cfg.HelloWait = 10 * time.Second
	}
	if cfg.HostAddrs == nil {
		cfg.HostAddrs = func() []netip.Addr { return nil }
	}
	if cfg.Metrics == nil {
		cfg.Metrics = &metrics.Registry{}
	}
	return &Proxy{cfg: cfg, decisions: cfg.Metrics.Counter("loftbox_egress_decisions_total", "Egress proxy decisions by action and reason.", "action", "reason")}
}

func (p *Proxy) slotBinding(r *http.Request) (SlotBinding, bool) {
	local, ok := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	if !ok {
		return SlotBinding{}, false
	}
	ap, err := netip.ParseAddrPort(local.String())
	if err != nil {
		return SlotBinding{}, false
	}
	slot, ok := addr.SlotForHostIP(ap.Addr())
	if !ok && p.cfg.DefaultSlot != nil && ap.Addr().IsLoopback() {
		slot, ok = *p.cfg.DefaultSlot, true
	}
	if !ok {
		return SlotBinding{}, false
	}
	if p.cfg.Slots != nil {
		return p.cfg.Slots(slot)
	}
	if p.cfg.Tenants != nil {
		if id, ok := p.cfg.Tenants(slot); ok {
			return SlotBinding{Tenant: id}, true
		}
	}
	return SlotBinding{}, false
}

func (p *Proxy) identify(r *http.Request, id tenant.ID) string {
	if p.cfg.IdentityKey.IsZero() {
		return identityGuest
	}
	auth := r.Header.Get("Proxy-Authorization")
	if len(auth) < 6 || !strings.EqualFold(auth[:6], "Basic ") {
		return identityGuest
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(auth[6:]))
	if err != nil {
		return identityGuest
	}
	ident, tok, ok := strings.Cut(string(raw), ":")
	if !ok || ident == "" || ident == identityGuest {
		return identityGuest
	}
	if !p.cfg.IdentityKey.HMAC(string(id), ident).EqualString(tok) {
		return identityGuest
	}
	return ident
}

func (p *Proxy) audit(e Event) {
	p.decisions.Add(1, e.Action, e.Reason)
	data, err := json.Marshal(e)
	if err != nil {
		return
	}
	p.auditMu.Lock()
	defer p.auditMu.Unlock()
	if _, err := p.cfg.Audit.Write(append(data, '\n')); err != nil {
		p.cfg.Log.Error("egress audit write", "err", err)
	}
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ev := Event{TS: p.cfg.Clock.Now().UTC(), Identity: identityGuest, Method: r.Method}
	binding, ok := p.slotBinding(r)
	if !ok {
		ev.Action, ev.Reason = deny, "unknown_slot"
		p.audit(ev)
		http.Error(w, "egress proxy: no tenant is bound to this slot", http.StatusForbidden)
		return
	}
	ev.Tenant = binding.Tenant
	ev.Identity = p.identify(r, binding.Tenant)
	var signInHosts []string
	if agent, ok := binding.Agents[ev.Identity]; ok && agent.SignIn == "user" {
		signInHosts = agent.SignInHosts
	}
	target := r.Host
	defaultPort := 443
	if r.Method != http.MethodConnect {
		if r.URL.Scheme != "http" || r.URL.Host == "" {
			ev.Action, ev.Reason = deny, "not_a_proxy_request"
			p.audit(ev)
			http.Error(w, "egress proxy: send absolute http:// URLs or CONNECT", http.StatusBadRequest)
			return
		}
		target, defaultPort = r.URL.Host, 80
	}
	host, port, reason := p.check(target, defaultPort, ev.Identity, signInHosts)
	ev.Host, ev.Port = host, port
	if reason != "" {
		ev.Action, ev.Reason = deny, reason
		p.audit(ev)
		http.Error(w, "egress proxy: denied ("+reason+")", http.StatusForbidden)
		return
	}
	upstream, reason := p.dial(r.Context(), host, port)
	if reason != "" {
		ev.Action, ev.Reason = deny, reason
		p.audit(ev)
		http.Error(w, "egress proxy: denied ("+reason+")", http.StatusBadGateway)
		return
	}
	if r.Method == http.MethodConnect {
		p.tunnel(w, upstream, &ev)
		return
	}
	p.forward(w, r, upstream, &ev)
}

func (p *Proxy) check(target string, defaultPort int, identity string, signInHosts []string) (string, int, string) {
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		host, portText = target, strconv.Itoa(defaultPort)
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port <= 0 || port > 65535 {
		return host, 0, "invalid_target"
	}
	host = strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	if host == "" || strings.ContainsAny(host, "/\\ \t\r\n%@") {
		return host, port, "invalid_target"
	}
	if !allowedPorts[port] {
		return host, port, "port"
	}
	policy, ok := p.cfg.Policy.Policy()
	if !ok {
		return host, port, "no_policy"
	}
	if action, reason := policy.decide(host, identity, signInHosts); action != allow {
		return host, port, reason
	}
	return host, port, ""
}

func (p *Proxy) dial(ctx context.Context, host string, port int) (net.Conn, string) {
	var ips []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		ips = []netip.Addr{ip}
	} else {
		resolved, err := p.cfg.Resolver.LookupNetIP(ctx, "ip", host)
		if err != nil || len(resolved) == 0 {
			return nil, "resolve_failed"
		}
		ips = resolved
	}
	own := p.cfg.HostAddrs()
	for _, ip := range ips {
		if p.forbidden(ip.Unmap(), own) {
			return nil, "forbidden_address"
		}
	}
	var lastErr error
	for _, ip := range ips {
		conn, err := p.cfg.Dialer.DialContext(ctx, "tcp", netip.AddrPortFrom(ip.Unmap(), uint16(port)).String())
		if err == nil {
			return conn, ""
		}
		lastErr = err
	}
	p.cfg.Log.Warn("egress dial failed", "host", host, "err", lastErr)
	return nil, "dial_failed"
}

func (p *Proxy) forbidden(ip netip.Addr, own []netip.Addr) bool {
	if p.cfg.AllowLocal && ip.IsLoopback() {
		return false
	}
	for _, prefix := range blocked {
		if prefix.Contains(ip) {
			return true
		}
	}
	for _, o := range own {
		if o.Unmap() == ip {
			return true
		}
	}
	return false
}

type counter struct {
	n atomic.Int64
}

func (c *counter) Write(p []byte) (int, error) {
	c.n.Add(int64(len(p)))
	return len(p), nil
}

func (p *Proxy) tunnel(w http.ResponseWriter, upstream net.Conn, ev *Event) {
	defer upstream.Close()
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "egress proxy: hijack unsupported", http.StatusInternalServerError)
		return
	}
	client, buf, err := hj.Hijack()
	if err != nil {
		return
	}
	defer client.Close()
	if _, err := client.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n")); err != nil {
		return
	}
	var reader io.Reader = client
	if buf != nil && buf.Reader.Buffered() > 0 {
		reader = io.MultiReader(io.LimitReader(buf, int64(buf.Reader.Buffered())), client)
	}
	sni, hello, err := readClientHello(client, reader, p.cfg.HelloWait)
	switch {
	case err != nil:
		ev.Action, ev.Reason = deny, "no_tls"
	case !strings.EqualFold(strings.TrimSuffix(sni, "."), ev.Host):
		ev.Action, ev.Reason = deny, "sni_mismatch"
	}
	if ev.Action == deny {
		p.audit(*ev)
		return
	}
	ev.Action = allow
	var up, down counter
	if _, err := upstream.Write(hello); err != nil {
		return
	}
	up.n.Add(int64(len(hello)))
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(io.MultiWriter(upstream, &up), reader)
		closeWrite(upstream)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(io.MultiWriter(client, &down), upstream)
		closeWrite(client)
		done <- struct{}{}
	}()
	<-done
	<-done
	ev.BytesUp, ev.BytesDown = up.n.Load(), down.n.Load()
	p.audit(*ev)
}

func closeWrite(c net.Conn) {
	if cw, ok := c.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
		return
	}
	_ = c.Close()
}

var hopHeaders = []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade"}

func (p *Proxy) forward(w http.ResponseWriter, r *http.Request, upstream net.Conn, ev *Event) {
	defer upstream.Close()
	out := r.Clone(r.Context())
	out.RequestURI = ""
	for _, h := range hopHeaders {
		out.Header.Del(h)
	}
	var up counter
	out.Body = io.NopCloser(io.TeeReader(r.Body, &up))
	if err := upstream.SetDeadline(time.Now().Add(5 * time.Minute)); err != nil {
		return
	}
	if err := out.Write(upstream); err != nil {
		ev.Action, ev.Reason = deny, "upstream_write"
		p.audit(*ev)
		http.Error(w, "egress proxy: upstream write failed", http.StatusBadGateway)
		return
	}
	resp, err := http.ReadResponse(bufio.NewReader(upstream), out)
	if err != nil {
		ev.Action, ev.Reason = deny, "upstream_read"
		p.audit(*ev)
		http.Error(w, "egress proxy: upstream read failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	for _, h := range hopHeaders {
		resp.Header.Del(h)
	}
	for k, v := range resp.Header {
		w.Header()[k] = v
	}
	w.WriteHeader(resp.StatusCode)
	var down counter
	_, _ = io.Copy(io.MultiWriter(w, &down), resp.Body)
	ev.Action, ev.BytesUp, ev.BytesDown = allow, up.n.Load(), down.n.Load()
	p.audit(*ev)
}

func SlotBindings(slotsDir string) func(addr.Slot) (SlotBinding, bool) {
	return func(s addr.Slot) (SlotBinding, bool) {
		cfgDir := filepath.Join(slotsDir, strconv.Itoa(int(s)), "config")
		data, err := os.ReadFile(filepath.Join(cfgDir, "identity.json"))
		if err != nil {
			return SlotBinding{}, false
		}
		var ident struct {
			Tenant tenant.ID `json:"tenant"`
		}
		if json.Unmarshal(data, &ident) != nil || ident.Tenant == "" {
			return SlotBinding{}, false
		}
		binding := SlotBinding{Tenant: ident.Tenant, Agents: map[string]AgentBinding{}}
		if raw, err := os.ReadFile(filepath.Join(cfgDir, "agents.json")); err == nil {
			var doc struct {
				Agents []struct {
					Name        string   `json:"name"`
					SignIn      string   `json:"signIn"`
					SignInHosts []string `json:"signInHosts"`
				} `json:"agents"`
			}
			if json.Unmarshal(raw, &doc) == nil {
				for _, a := range doc.Agents {
					if a.Name != "" {
						binding.Agents[a.Name] = AgentBinding{SignIn: a.SignIn, SignInHosts: a.SignInHosts}
					}
				}
			}
		}
		return binding, true
	}
}

func HostAddrs() []netip.Addr {
	ifaddrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var out []netip.Addr
	for _, a := range ifaddrs {
		if prefix, err := netip.ParsePrefix(a.String()); err == nil {
			out = append(out, prefix.Addr())
		}
	}
	return out
}

func Serve(ctx context.Context, p *Proxy, binds []addr.Bind) error {
	errc := make(chan error, len(binds))
	for _, b := range binds {
		ln, err := addr.Listen(ctx, b)
		if err != nil {
			return err
		}
		go func() { errc <- httpx.Serve(ctx, ln, p) }()
	}
	var errs []error
	for range binds {
		if err := <-errc; err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
