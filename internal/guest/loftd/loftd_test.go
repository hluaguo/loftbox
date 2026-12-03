package loftd_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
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

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/loftd"
	"loftbox/internal/guest/pty"
	"loftbox/internal/guest/setup"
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

const rfb33 = "RFB 003.003\n"

const rfb38 = "RFB 003.008\n"

type fakeVNC struct {
	ln       net.Listener
	version  string
	security byte
	mu       sync.Mutex
	received [][]byte
	shared   []byte
	client   string
	accepts  int
	refusal  string
}

func (v *fakeVNC) sessions() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.shared)
}

func (v *fakeVNC) accepted() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.accepts
}

func (v *fakeVNC) refuse(reason string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.refusal = reason
}

func (v *fakeVNC) clientVersion() string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.client
}

func shortSockDir(t *testing.T, prefix string) string {
	t.Helper()
	d, err := os.MkdirTemp("", prefix)
	if err != nil {
		t.Fatal(err)
	}
	if len(d) > 70 {
		_ = os.RemoveAll(d)
		d, err = os.MkdirTemp("/tmp", prefix)
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(d) })
	return d
}

func newFakeVNC(t *testing.T) *fakeVNC {
	return newFakeVNCWith(t, rfb38, 1)
}

func newFakeVNCWith(t *testing.T, version string, security byte) *fakeVNC {
	t.Helper()
	dir := shortSockDir(t, "vnc-")
	ln, err := addr.ListenUnix(t.Context(), filepath.Join(dir, "s"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	v := &fakeVNC{ln: ln, version: version, security: security}
	go v.serve()
	return v
}

func (v *fakeVNC) serve() {
	for {
		conn, err := v.ln.Accept()
		if err != nil {
			return
		}
		v.mu.Lock()
		v.accepts++
		v.mu.Unlock()
		go v.handle(conn)
	}
}

func (v *fakeVNC) handle(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	v.mu.Lock()
	refusal := v.refusal
	v.mu.Unlock()
	if refusal != "" {
		v.refuseConnection(conn, refusal)
		return
	}
	conn.Write([]byte(v.version))
	ver := make([]byte, 12)
	if _, err := io.ReadFull(r, ver); err != nil {
		return
	}
	v.mu.Lock()
	v.client = string(ver)
	v.mu.Unlock()
	if v.version == rfb33 {
		conn.Write([]byte{0, 0, 0, v.security})
	} else {
		conn.Write([]byte{1, v.security})
		if _, err := r.ReadByte(); err != nil {
			return
		}
		conn.Write([]byte{0, 0, 0, 0})
	}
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

func (v *fakeVNC) refuseConnection(conn net.Conn, reason string) {
	if v.version == rfb33 {
		conn.Write([]byte(rfb33))
		conn.Write([]byte{0, 0, 0, 0})
	} else {
		conn.Write([]byte(rfb38))
		conn.Write([]byte{0})
	}
	size := make([]byte, 4)
	binary.BigEndian.PutUint32(size, uint32(len(reason)))
	conn.Write(append(size, reason...))
	_, _ = io.Copy(io.Discard, conn)
}

func (v *fakeVNC) bytes() []byte {
	v.mu.Lock()
	defer v.mu.Unlock()
	return bytes.Join(v.received, nil)
}

type env struct {
	srv     *httptest.Server
	vnc     *fakeVNC
	control *loftd.Control
	ws      string
	key     string
	cuaDown *atomic.Bool
}

func startFakeACPAgent(t *testing.T, sockPath string) {
	t.Helper()
	ln, err := addr.ListenUnix(t.Context(), sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				for {
					line, rerr := r.ReadBytes('\n')
					trimmed := bytes.TrimSpace(line)
					if len(trimmed) > 0 {
						var msg struct {
							ID     json.RawMessage `json:"id"`
							Method string          `json:"method"`
						}
						if json.Unmarshal(trimmed, &msg) == nil && len(bytes.TrimSpace(msg.ID)) > 0 {
							var res any = map[string]any{}
							switch msg.Method {
							case "initialize":
								res = map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{"loadSession": true}}
							case "session/new":
								res = map[string]any{"sessionId": "agent-s1", "configOptions": []any{}}
							case "session/prompt":
								res = map[string]any{"stopReason": "end_turn"}
							}
							b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": res})
							_, _ = c.Write(append(b, '\n'))
						}
					}
					if rerr != nil {
						return
					}
				}
			}(c)
		}
	}()
}

func startFakeTerminal(t *testing.T, sockPath string) {
	t.Helper()
	ln, err := addr.ListenUnix(t.Context(), sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_ = pty.Run(t.Context(), c, c, "/bin/sh")
			}(c)
		}
	}()
}

var placeholderViewer = fstest.MapFS{"index.html": {Data: []byte("novnc")}}

var placeholderUI = fstest.MapFS{"index.html": {Data: []byte("loftbox workspace")}}

func newEnv(t *testing.T) *env {
	return newEnvWith(t, placeholderUI, placeholderViewer, nil)
}

func newEnvWithUI(t *testing.T, ui fs.FS) *env {
	return newEnvWith(t, ui, placeholderViewer, nil)
}

func newEnvWithViewer(t *testing.T, viewer fs.FS) *env {
	return newEnvWith(t, placeholderUI, viewer, nil)
}

func newEnvWithClock(t *testing.T) (*env, *clock.Fake) {
	fake := clock.NewFake(time.Now())
	return newEnvWith(t, placeholderUI, placeholderViewer, fake), fake
}

func newEnvWith(t *testing.T, ui, viewer fs.FS, deskClock clock.Clock) *env {
	return newEnvWithVNC(t, ui, viewer, deskClock, newFakeVNC(t))
}

func newEnvWithVNC(t *testing.T, ui, viewer fs.FS, deskClock clock.Clock, vnc *fakeVNC) *env {
	t.Helper()
	if deskClock == nil {
		deskClock = clock.Real{}
	}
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
	sessDir := filepath.Join(base, "sessions")
	if err := os.Mkdir(sessDir, 0o700); err != nil {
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
	sessRoot, err := confined.Open(sessDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sessRoot.Close() })
	sessStore, err := acp.NewSessionStore(sessRoot)
	if err != nil {
		t.Fatal(err)
	}
	sockDir := shortSockDir(t, "loftd-")
	agentSock := filepath.Join(sockDir, "loft.sock")
	startFakeACPAgent(t, agentSock)
	termSock := filepath.Join(sockDir, "term.sock")
	startFakeTerminal(t, termSock)

	control := &loftd.Control{}
	mgr, err := acp.NewManager(t.Context(), acp.Config{
		Agents: []setup.RuntimeAgent{{
			Name:   "loft",
			Label:  "Loft",
			SignIn: "gateway",
			Socket: agentSock,
		}},
		DefaultAgent: "loft",
		WorkspaceDir: ws,
		Sessions:     sessStore,
		Clock:        clock.Real{},
		OnInput:      control.Input,
	})
	if err != nil {
		t.Fatal(err)
	}
	s, err := loftd.New(loftd.Config{
		Tenant: alice,
		Account: loftd.Account{
			Tenant: alice,
			Email:  "alice@corp.test",
			Name:   "Alice",
			Portal: "http://loft.test",
			Slot:   0,
		},
		Key:         secret.New([]byte("loftd-key")),
		Cua:         cua.URL,
		Workspace:   root,
		ACP:         mgr,
		Terminal:    &pty.Terminal{Socket: termSock, OnInput: control.Input, Clock: clock.Real{}},
		WorkspaceUI: ui,
		Desktop:     &loftd.Desktop{Socket: vnc.ln.Addr().String(), Control: control, Clock: deskClock},
		Viewer:      viewer,
		Disk:        fixedDisk{},
		Client:      httpx.Client(2 * time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &env{srv: srv, vnc: vnc, control: control, ws: ws, key: "loftd-key", cuaDown: cuaDown}
}

func (e *env) req(t *testing.T, method, path, body string, creds bool) (*http.Response, string) {
	return e.reqWith(t, method, path, body, nil, creds)
}

func (e *env) reqWith(t *testing.T, method, path, body string, hdr http.Header, creds bool) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, e.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, vs := range hdr {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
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
	for _, p := range []string{"/status", "/acp/ws", "/terminal/ws", "/"} {
		for _, c := range []struct{ tenant, key string }{{"", ""}, {string(alice), "wrong"}, {"t_bbbbbbbbbbbbbbbb", "loftd-key"}} {
			req, _ := http.NewRequestWithContext(t.Context(), "GET", e.srv.URL+p, nil)
			req.Header.Set("X-Loftbox-Tenant", c.tenant)
			req.Header.Set("X-Loftbox-Key", c.key)
			resp, err := e.srv.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != 401 {
				t.Errorf("%s tenant %q key %q: %d", p, c.tenant, c.key, resp.StatusCode)
			}
		}
	}
	resp, body := e.req(t, "GET", "/", "", true)
	if resp.StatusCode != 200 || body != "loftbox workspace" {
		t.Fatalf("workspace ui: %d %q", resp.StatusCode, body)
	}
}

func TestStatusAndInputs(t *testing.T) {
	e := newEnv(t)
	_, body := e.req(t, "GET", "/status", "", true)
	var st map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"ready", "account", "busy", "lastInput", "agents", "desktop", "cua", "disk"} {
		if _, ok := st[k]; !ok {
			t.Fatalf("status missing %s: %s", k, body)
		}
	}
	if string(st["ready"]) != "true" || string(st["busy"]) != "false" || !strings.Contains(string(st["agents"]), `"name":"loft"`) || !strings.Contains(string(st["desktop"]), `"running":true`) || string(st["disk"]) != `{"usedBytes":10,"totalBytes":100}` || string(st["cua"]) != `{"ok":true}` {
		t.Fatalf("status %s", body)
	}
	if string(st["account"]) != `{"tenant":"`+string(alice)+`","email":"alice@corp.test","name":"Alice","portal":"http://loft.test","slot":0}` {
		t.Fatalf("account %s", st["account"])
	}

	hdr := http.Header{"X-Loftbox-Tenant": {string(alice)}, "X-Loftbox-Key": {e.key}}
	acpWS, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/acp/ws", &websocket.DialOptions{
		HTTPClient: httpx.Client(5 * time.Second),
		HTTPHeader: hdr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer acpWS.CloseNow()
	_, _, _ = acpWS.Read(t.Context())
	if err := acpWS.Write(t.Context(), websocket.MessageText, []byte(`{"type":"session.new","agent":"loft"}`)); err != nil {
		t.Fatal(err)
	}
	_, _, err = acpWS.Read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if e.control.LastInput().IsZero() {
		t.Fatal("/acp/ws session.new did not record input")
	}

	termWS, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/terminal/ws", &websocket.DialOptions{
		HTTPClient: httpx.Client(5 * time.Second),
		HTTPHeader: hdr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer termWS.CloseNow()
	prev := e.control.LastInput()
	if err := termWS.Write(t.Context(), websocket.MessageText, []byte(`{"type":"input","data":"echo ok\n"}`)); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "terminal output", func() bool {
		return e.control.LastInput().After(prev)
	})
	_, body2 := e.req(t, "GET", "/status", "", true)
	var parsed struct {
		LastInput int64 `json:"lastInput"`
	}
	if err := json.Unmarshal([]byte(body2), &parsed); err != nil || parsed.LastInput == 0 {
		t.Fatalf("expected non-zero lastInput in /status, got %s (%v)", body2, err)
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

func TestDirectoryRevalidationTracksFileEdits(t *testing.T) {
	e := newEnv(t)
	if resp, _ := e.req(t, "PUT", "/files/notes/a.txt", "hello", true); resp.StatusCode != 201 {
		t.Fatalf("create file: %d", resp.StatusCode)
	}
	resp, _ := e.req(t, "GET", "/files/notes", "", true)
	tag := resp.Header.Get("ETag")
	if tag == "" {
		t.Fatal("missing directory ETag")
	}
	headers := http.Header{"If-None-Match": {tag}}
	resp, body := e.reqWith(t, "GET", "/files/notes", "", headers, true)
	if resp.StatusCode != http.StatusNotModified || body != "" || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("unchanged directory: %d, %q, %v", resp.StatusCode, body, resp.Header)
	}
	// An in-place write leaves the containing directory's mtime unchanged.
	if err := os.WriteFile(filepath.Join(e.ws, "notes", "a.txt"), []byte("longer"), 0o600); err != nil {
		t.Fatal(err)
	}
	resp, body = e.reqWith(t, "GET", "/files/notes", "", headers, true)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"size":6`) || resp.Header.Get("ETag") == tag {
		t.Fatalf("edited file: %d, %q, %v", resp.StatusCode, body, resp.Header)
	}
}

func TestFiles(t *testing.T) {
	e := newEnv(t)
	if resp, body := e.req(t, "PUT", "/files/notes/a.txt", "hello", true); resp.StatusCode != 201 {
		t.Fatalf("put into a missing dir: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, "GET", "/files/notes/a.txt", "", true); resp.StatusCode != 200 || body != "hello" {
		t.Fatalf("get from a created dir: %d %q", resp.StatusCode, body)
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

func TestPutCreatesParents(t *testing.T) {
	e := newEnv(t)
	if resp, body := e.req(t, "PUT", "/files/notes/2026/today.md", "nested", true); resp.StatusCode != 201 {
		t.Fatalf("put nested: %d %s", resp.StatusCode, body)
	}
	resp, body := e.req(t, "GET", "/files/notes/2026/today.md", "", true)
	if resp.StatusCode != 200 || body != "nested" {
		t.Fatalf("get nested: %d %q", resp.StatusCode, body)
	}
	info, err := os.Stat(filepath.Join(e.ws, "notes", "2026"))
	if err != nil || !info.IsDir() {
		t.Fatalf("parent directories: %v", err)
	}
	resp, body = e.req(t, "GET", "/files/notes", "", true)
	if resp.StatusCode != 200 || !strings.Contains(body, `"name":"2026","dir":true`) {
		t.Fatalf("listing of a created dir: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, "PUT", "/files/notes/2026/today.md", "replaced", true); resp.StatusCode != 201 {
		t.Fatalf("overwrite: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, "GET", "/files/notes/2026/today.md", "", true); resp.StatusCode != 200 || body != "replaced" {
		t.Fatalf("overwritten: %d %q", resp.StatusCode, body)
	}
	if entries, err := os.ReadDir(filepath.Join(e.ws, "notes", "2026")); err != nil || len(entries) != 1 {
		t.Fatalf("temporary file left behind: %v %v", entries, err)
	}
	for _, p := range []string{
		"/files/%2e%2e/escape.md",
		"/files/notes/%2e%2e/%2e%2e/escape.md",
		"/files/link/escape.md",
		"/files/a%5cb.md",
	} {
		if resp, body := e.req(t, "PUT", p, "pwned", true); resp.StatusCode >= 200 && resp.StatusCode <= 299 {
			t.Errorf("PUT %s: %d %s", p, resp.StatusCode, body)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(e.ws), "escape.md")); err == nil {
		t.Fatal("PUT escaped the workspace")
	}
	if data, _ := os.ReadFile(filepath.Join(filepath.Dir(e.ws), "secret")); string(data) != "outside" {
		t.Fatal("PUT through a symlink wrote outside the workspace")
	}
}

func rfbClient(t *testing.T, e *env, query string) (net.Conn, func()) {
	t.Helper()
	conn, done := desktopConn(t, e, query)
	rfb38Handshake(t, conn, 1)
	return conn, done
}

func rfb38Handshake(t *testing.T, conn net.Conn, shared byte) {
	t.Helper()
	r := bufio.NewReader(conn)
	ver := make([]byte, 12)
	if _, err := io.ReadFull(r, ver); err != nil || string(ver) != rfb38 {
		t.Fatalf("version %q %v", ver, err)
	}
	conn.Write(ver)
	sec := make([]byte, 2)
	io.ReadFull(r, sec)
	conn.Write([]byte{1})
	io.ReadFull(r, make([]byte, 4))
	conn.Write([]byte{shared})
	io.ReadFull(r, make([]byte, 28))
}

func desktopConn(t *testing.T, e *env, query string) (net.Conn, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	hdr := http.Header{"X-Loftbox-Tenant": {string(alice)}, "X-Loftbox-Key": {e.key}}
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/desktop/ws"+query, &websocket.DialOptions{HTTPHeader: hdr, Subprotocols: []string{"binary"}})
	if err != nil {
		t.Fatal(err)
	}
	conn := websocket.NetConn(ctx, c, websocket.MessageBinary)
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
		t.Fatalf("client init %d, want the viewer's own shared flag 1", e.vnc.shared[0])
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
	release, taken := control.Take()
	if !taken {
		t.Fatal("the gate test could not take control of a free desktop")
	}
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

func TestComputerWakeOnFirstAllowedCommand(t *testing.T) {
	dir := t.TempDir()
	root, err := confined.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	var probes atomic.Int32
	var actions atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/status" {
			if probes.Add(1) < 3 {
				w.WriteHeader(http.StatusServiceUnavailable)
			}
			return
		}
		actions.Add(1)
	}))
	defer upstream.Close()
	gate := (&loftd.Gate{WakeDir: root, Allow: []loftd.Kind{loftd.Observe}, Control: &loftd.Control{}, Upstream: upstream.URL, Client: upstream.Client(), Log: io.Discard, Clock: clock.Real{}}).Handler()
	gate.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/status", nil))
	gate.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/cmd", strings.NewReader(`{"command":"click"}`)))
	if _, err := root.Stat("request"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("expected sleeping desktop, stat returned %v", err)
	}
	gate.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/cmd", strings.NewReader(`{"command":"screenshot"}`)))
	if _, err := root.Stat("request"); err != nil {
		t.Fatal(err)
	}
	if probes.Load() != 3 || actions.Load() != 1 {
		t.Fatalf("status probes=%d, forwarded actions=%d", probes.Load(), actions.Load())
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
