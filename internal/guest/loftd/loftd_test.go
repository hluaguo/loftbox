package loftd_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

var alice = tenant.Derive("https://idp.test", "alice")

type fixedDisk struct{}

func (fixedDisk) Usage() (uint64, uint64, error) { return 10, 100, nil }

type fakeVNC struct {
	ln       net.Listener
	mu       sync.Mutex
	received [][]byte
	shared   []byte
}

func newFakeVNC(t *testing.T) *fakeVNC {
	t.Helper()
	dir, err := os.MkdirTemp("", "vnc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	ln, err := addr.ListenUnix(t.Context(), filepath.Join(dir, "s"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	v := &fakeVNC{ln: ln}
	go v.serve()
	return v
}

func (v *fakeVNC) serve() {
	for {
		conn, err := v.ln.Accept()
		if err != nil {
			return
		}
		go v.handle(conn)
	}
}

func (v *fakeVNC) handle(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	conn.Write([]byte("RFB 003.008\n"))
	ver := make([]byte, 12)
	if _, err := io.ReadFull(r, ver); err != nil {
		return
	}
	conn.Write([]byte{1, 1})
	if _, err := r.ReadByte(); err != nil {
		return
	}
	conn.Write([]byte{0, 0, 0, 0})
	shared, err := r.ReadByte()
	if err != nil {
		return
	}
	v.mu.Lock()
	v.shared = append(v.shared, shared)
	v.mu.Unlock()
	init := []byte{0, 4, 0, 3, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 4, 'l', 'o', 'f', 't'}
	conn.Write(init)
	buf := make([]byte, 4096)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			v.mu.Lock()
			v.received = append(v.received, bytes.Clone(buf[:n]))
			v.mu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

func (v *fakeVNC) bytes() []byte {
	v.mu.Lock()
	defer v.mu.Unlock()
	return bytes.Join(v.received, nil)
}

type env struct {
	srv      *httptest.Server
	agentHdr chan http.Header
	vnc      *fakeVNC
	control  *loftd.Control
	ws       string
	key      string
	cuaDown  *atomic.Bool
}

func newEnv(t *testing.T) *env {
	t.Helper()
	hdrs := make(chan http.Header, 10)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.WriteHeader(200)
		case "/busy":
			fmt.Fprint(w, `{"busy":true}`)
		default:
			hdrs <- r.Header.Clone()
			fmt.Fprintf(w, "agent %s", r.URL.Path)
		}
	}))
	t.Cleanup(agent.Close)
	cuaDown := &atomic.Bool{}
	cua := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cuaDown.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"status":"ok"}`)
	}))
	t.Cleanup(cua.Close)
	base := t.TempDir()
	ws := filepath.Join(base, "workspace")
	if err := os.Mkdir(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base, "secret"), []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../secret", filepath.Join(ws, "link")); err != nil {
		t.Fatal(err)
	}
	root, err := confined.Open(ws)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	vnc := newFakeVNC(t)
	control := &loftd.Control{}
	s, err := loftd.New(loftd.Config{
		Tenant: alice, Key: secret.New([]byte("loftd-key")), Agent: agent.URL, Cua: cua.URL, Workspace: root,
		Desktop: &loftd.Desktop{Socket: vnc.ln.Addr().String(), Control: control, Clock: clock.Real{}},
		Viewer:  fstest.MapFS{"index.html": {Data: []byte("novnc")}}, Disk: fixedDisk{}, Client: httpx.Client(2 * time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &env{srv: srv, agentHdr: hdrs, vnc: vnc, control: control, ws: ws, key: "loftd-key", cuaDown: cuaDown}
}

func (e *env) req(t *testing.T, method, path, body string, creds bool) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, e.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if creds {
		req.Header.Set("X-Loftbox-Tenant", string(alice))
		req.Header.Set("X-Loftbox-Key", e.key)
	}
	resp, err := e.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp, string(data)
}

func TestCredentials(t *testing.T) {
	e := newEnv(t)
	for _, c := range []struct{ tenant, key string }{{"", ""}, {string(alice), "wrong"}, {"t_bbbbbbbbbbbbbbbb", "loftd-key"}} {
		req, _ := http.NewRequestWithContext(t.Context(), "GET", e.srv.URL+"/status", nil)
		req.Header.Set("X-Loftbox-Tenant", c.tenant)
		req.Header.Set("X-Loftbox-Key", c.key)
		resp, err := e.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 401 {
			t.Errorf("tenant %q key %q: %d", c.tenant, c.key, resp.StatusCode)
		}
	}
	resp, body := e.req(t, "GET", "/sessions", "", true)
	if resp.StatusCode != 200 || body != "agent /sessions" {
		t.Fatalf("proxy: %d %s", resp.StatusCode, body)
	}
	hdr := <-e.agentHdr
	for name := range hdr {
		if strings.HasPrefix(strings.ToLower(name), "x-loftbox-") {
			t.Fatalf("agent received %s", name)
		}
	}
}

func TestStatus(t *testing.T) {
	e := newEnv(t)
	_, body := e.req(t, "GET", "/status", "", true)
	var st map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"ready", "busy", "agent", "desktop", "cua", "disk"} {
		if _, ok := st[k]; !ok {
			t.Fatalf("status missing %s: %s", k, body)
		}
	}
	if string(st["ready"]) != "true" || string(st["busy"]) != "true" || !strings.Contains(string(st["desktop"]), `"running":true`) || string(st["disk"]) != `{"usedBytes":10,"totalBytes":100}` || string(st["cua"]) != `{"ok":true}` {
		t.Fatalf("status %s", body)
	}
}

func TestStatusReportsProbeErrors(t *testing.T) {
	e := newEnv(t)
	e.cuaDown.Store(true)
	_, body := e.req(t, "GET", "/status", "", true)
	var st struct {
		Cua struct {
			OK    bool   `json:"ok"`
			Error string `json:"error"`
		} `json:"cua"`
	}
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatal(err)
	}
	if st.Cua.OK || !strings.Contains(st.Cua.Error, "status 503") {
		t.Fatalf("status %s", body)
	}
}

func TestFiles(t *testing.T) {
	e := newEnv(t)
	if resp, body := e.req(t, "PUT", "/files/notes/a.txt", "hello", true); resp.StatusCode != 404 {
		t.Fatalf("put into a missing dir: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, "PUT", "/files/a.txt", "hello", true); resp.StatusCode != 201 {
		t.Fatalf("put: %d %s", resp.StatusCode, body)
	}
	resp, body := e.req(t, "GET", "/files/a.txt", "", true)
	if resp.StatusCode != 200 || body != "hello" || !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "attachment") || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("get: %d %s %v", resp.StatusCode, body, resp.Header)
	}
	resp, body = e.req(t, "GET", "/files/", "", true)
	if resp.StatusCode != 200 || !strings.Contains(body, `"name":"a.txt"`) || !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("listing: %d %s", resp.StatusCode, body)
	}
	for _, p := range []string{"/files/link", "/files/%2e%2e/secret", "/files/..%2fsecret"} {
		if resp, body := e.req(t, "GET", p, "", true); resp.StatusCode == 200 {
			t.Errorf("GET %s escaped: %s", p, body)
		}
	}
	if resp, _ := e.req(t, "PUT", "/files/link", "pwned", true); resp.StatusCode == 201 {
		data, _ := os.ReadFile(filepath.Join(filepath.Dir(e.ws), "secret"))
		if string(data) != "outside" {
			t.Fatal("PUT through a symlink wrote outside the workspace")
		}
	}
	if resp, _ := e.req(t, "DELETE", "/files/a.txt", "", true); resp.StatusCode != 204 {
		t.Fatalf("delete: %d", resp.StatusCode)
	}
	if resp, _ := e.req(t, "GET", "/files/a.txt", "", true); resp.StatusCode != 404 {
		t.Fatalf("after delete: %d", resp.StatusCode)
	}
}

func rfbClient(t *testing.T, e *env, query string) (net.Conn, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	hdr := http.Header{"X-Loftbox-Tenant": {string(alice)}, "X-Loftbox-Key": {e.key}}
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/desktop/ws"+query, &websocket.DialOptions{HTTPHeader: hdr, Subprotocols: []string{"binary"}})
	if err != nil {
		t.Fatal(err)
	}
	conn := websocket.NetConn(ctx, c, websocket.MessageBinary)
	r := bufio.NewReader(conn)
	ver := make([]byte, 12)
	if _, err := io.ReadFull(r, ver); err != nil || string(ver) != "RFB 003.008\n" {
		t.Fatalf("version %q %v", ver, err)
	}
	conn.Write(ver)
	sec := make([]byte, 2)
	io.ReadFull(r, sec)
	conn.Write([]byte{1})
	io.ReadFull(r, make([]byte, 4))
	conn.Write([]byte{0})
	io.ReadFull(r, make([]byte, 28))
	return conn, func() { conn.Close(); cancel() }
}

func key(down byte) []byte {
	m := make([]byte, 8)
	m[0], m[1] = 4, down
	binary.BigEndian.PutUint32(m[4:], 0x61)
	return m
}

func fbur() []byte { return []byte{3, 0, 0, 0, 0, 0, 0, 4, 0, 3} }

func pointer() []byte { return []byte{5, 1, 0, 10, 0, 20} }

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.NewTimer(3 * time.Second)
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

func TestDesktopViewerCannotSendInput(t *testing.T) {
	e := newEnv(t)
	conn, done := rfbClient(t, e, "")
	defer done()
	conn.Write(append(append(key(1), pointer()...), fbur()...))
	waitFor(t, "update request", func() bool { return bytes.Contains(e.vnc.bytes(), fbur()) })
	if got := e.vnc.bytes(); bytes.Contains(got, key(1)) || bytes.Contains(got, pointer()) {
		t.Fatalf("view-only input reached the server: %v", got)
	}
	if e.control.Held() {
		t.Fatal("viewer took control")
	}
	if e.vnc.shared[0] != 1 {
		t.Fatal("client init not forced shared")
	}
}

func TestDesktopControllerSendsInputAndHoldsControl(t *testing.T) {
	e := newEnv(t)
	conn, done := rfbClient(t, e, "?control=1")
	waitFor(t, "control held", e.control.Held)
	conn.Write(append(key(1), pointer()...))
	waitFor(t, "input", func() bool { return bytes.Contains(e.vnc.bytes(), append(key(1), pointer()...)) })
	if e.control.LastInput().IsZero() {
		t.Fatal("input not recorded for idle tracking")
	}
	done()
	waitFor(t, "control released", func() bool { return !e.control.Held() })
}

func TestDesktopUnknownMessageCloses(t *testing.T) {
	e := newEnv(t)
	conn, done := rfbClient(t, e, "?control=1")
	defer done()
	conn.Write([]byte{77, 1, 2, 3})
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := conn.Read(make([]byte, 1)); err == nil {
		t.Fatal("connection stayed open after an unknown message")
	}
}

type fakeCua struct {
	srv  *httptest.Server
	mu   sync.Mutex
	cmds []string
}

func newFakeCua(t *testing.T) *fakeCua {
	t.Helper()
	f := &fakeCua{}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /cmd", func(w http.ResponseWriter, r *http.Request) {
		var c struct{ Command string }
		json.NewDecoder(r.Body).Decode(&c)
		f.mu.Lock()
		f.cmds = append(f.cmds, c.Command)
		f.mu.Unlock()
		fmt.Fprintf(w, "data: {\"success\": true, \"ran\": %q}\n\n", c.Command)
	})
	mux.HandleFunc("GET /ws", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			var cmd struct{ Command string }
			json.Unmarshal(data, &cmd)
			f.mu.Lock()
			f.cmds = append(f.cmds, cmd.Command)
			f.mu.Unlock()
			c.Write(r.Context(), websocket.MessageText, []byte(fmt.Sprintf(`{"success":true,"ran":%q}`, cmd.Command)))
		}
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.cmds = append(f.cmds, "PATH "+r.URL.Path)
		f.mu.Unlock()
	})
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

func TestGate(t *testing.T) {
	cua := newFakeCua(t)
	var log bytes.Buffer
	control := &loftd.Control{}
	g := &loftd.Gate{Allow: []loftd.Kind{loftd.Observe, loftd.Input}, Control: control, Upstream: cua.srv.URL, Client: httpx.Client(2 * time.Second), Log: &log, Clock: clock.Real{}}
	srv := httptest.NewServer(g.Handler())
	defer srv.Close()
	run := func(cmd string) string {
		resp, err := srv.Client().Post(srv.URL+"/cmd", "application/json", strings.NewReader(fmt.Sprintf(`{"command":%q,"params":{}}`, cmd)))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return string(data)
	}
	cases := map[string]string{
		"screenshot":    `"ran": "screenshot"`,
		"click":         `"ran": "left_click"`,
		"run_command":   `"error":"kind_not_allowed"`,
		"exec":          `"error":"kind_not_allowed"`,
		"shell":         `"error":"kind_not_allowed"`,
		"read_text":     `"error":"kind_not_allowed"`,
		"self_destruct": `"error":"unknown_command"`,
	}
	for cmd, want := range cases {
		if got := run(cmd); !strings.Contains(got, want) {
			t.Errorf("%s: %s, want %s", cmd, got, want)
		}
	}
	release := control.Take()
	if got := run("type_text"); !strings.Contains(got, `"error":"human_has_control"`) || !strings.HasPrefix(got, "data: ") {
		t.Fatalf("input during takeover: %s", got)
	}
	if got := run("screenshot"); !strings.Contains(got, `"ran": "screenshot"`) {
		t.Fatalf("observe during takeover: %s", got)
	}
	release()
	for _, p := range []string{"/pty", "/playwright_exec", "/responses", "/mcp"} {
		resp, err := srv.Client().Post(srv.URL+p, "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 403 {
			t.Errorf("%s: %d", p, resp.StatusCode)
		}
	}
	cua.mu.Lock()
	forwarded := strings.Join(cua.cmds, ",")
	cua.mu.Unlock()
	if strings.Contains(forwarded, "run_command") || strings.Contains(forwarded, "PATH") || strings.Contains(forwarded, "type_text") {
		t.Fatalf("denied commands reached cua: %s", forwarded)
	}
	lines := strings.Split(strings.TrimSpace(log.String()), "\n")
	if len(lines) != len(cases)+2 {
		t.Fatalf("logged %d actions", len(lines))
	}
	var first struct{ Kind, Action, Decision string }
	if err := json.Unmarshal([]byte(lines[0]), &first); err != nil || first.Action == "" || first.Decision == "" {
		t.Fatalf("action line %s", lines[0])
	}
}

func TestGateWebSocket(t *testing.T) {
	cua := newFakeCua(t)
	g := &loftd.Gate{Allow: []loftd.Kind{loftd.Observe}, Control: &loftd.Control{}, Upstream: cua.srv.URL, Client: httpx.Client(2 * time.Second), Log: io.Discard, Clock: clock.Real{}}
	srv := httptest.NewServer(g.Handler())
	defer srv.Close()
	c, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	for cmd, want := range map[string]string{"screenshot": `"ran":"screenshot"`, "left_click": `"error":"kind_not_allowed"`} {
		if err := c.Write(t.Context(), websocket.MessageText, []byte(fmt.Sprintf(`{"command":%q}`, cmd))); err != nil {
			t.Fatal(err)
		}
		_, data, err := c.Read(t.Context())
		if err != nil || !strings.Contains(string(data), want) {
			t.Fatalf("%s: %s %v", cmd, data, err)
		}
	}
}
