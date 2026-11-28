package acp_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/pty"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
)

func startExecPTY(t *testing.T, sock string) {
	t.Helper()
	ln, err := addr.ListenUnix(t.Context(), sock)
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
			go func() {
				defer c.Close()
				_ = pty.RunExec(t.Context(), c, c, []string{"/bin/sh", "-c"})
			}()
		}
	}()
}

func TestTerminalSignInRunsMethodAndReconnects(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	authSock := filepath.Join(dir, "auth.sock")
	mock := startFakeAgent(t, sock, true)
	startExecPTY(t, authSock)

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "usr", Label: "Usr", SignIn: "user", Socket: sock, AuthSocket: authSock},
		{Name: "gw", Label: "GW", SignIn: "gateway", Socket: sock},
	}, nil, nil)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /acp/ws", mgr.ServeWS)
	mux.HandleFunc("GET /auth/{agent}/terminal", mgr.ServeAuthTerminal)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	base := "ws" + strings.TrimPrefix(srv.URL, "http")

	for _, path := range []string{"/auth/gw/terminal?method=cli", "/auth/usr/terminal?method=oauth", "/auth/usr/terminal?method=nope"} {
		res, err := httpx.Client(5 * time.Second).Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", path, res.StatusCode)
		}
	}
	if _, err := mgr.Authenticate(t.Context(), "usr", "cli"); err == nil || !strings.Contains(err.Error(), "/auth/usr/terminal") {
		t.Fatalf("authenticate with a terminal method: %v", err)
	}

	acpWS := dialWS(t, base+"/acp/ws")
	if m := readWS(t, acpWS); m["type"] != "agents" {
		t.Fatalf("first frame %v", m)
	}
	accepts := mock.accepts.Load()

	term, _, err := websocket.Dial(t.Context(), base+"/auth/usr/terminal?method=cli", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer term.CloseNow()
	var out strings.Builder
	for {
		_, data, err := term.Read(t.Context())
		if err != nil {
			break
		}
		out.Write(data)
	}
	if !strings.Contains(out.String(), "__SIGNED_IN_claudeai__") {
		t.Fatalf("sign-in terminal output %q", out.String())
	}

	m := readWS(t, acpWS)
	if m["type"] != "authenticated" || m["agent"] != "usr" || m["methodId"] != "cli" || m["ok"] != true {
		t.Fatalf("authenticated frame %v", m)
	}
	m = readWS(t, acpWS)
	if m["type"] != "agents" {
		t.Fatalf("agents frame %v", m)
	}
	for _, a := range m["agents"].([]any) {
		if a.(map[string]any)["name"] == "usr" && a.(map[string]any)["connected"] == true {
			t.Fatalf("agent still connected after sign-in: %v", a)
		}
	}
	if _, err := mgr.NewSession(t.Context(), "usr", ""); err != nil {
		t.Fatal(err)
	}
	if mock.accepts.Load() != accepts+1 {
		t.Fatalf("accepts %d, want a fresh connection after sign-in (was %d)", mock.accepts.Load(), accepts)
	}
}

func TestURLElicitationDuringAuthenticate(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	gwSock := filepath.Join(dir, "gw.sock")
	mock := startFakeAgent(t, sock, true)
	gwMock := startFakeAgent(t, gwSock, true)

	answers := make(chan string, 4)
	mock.mu.Lock()
	mock.authHook = func(call func(string, any, any) error, notify func(string, any)) error {
		for _, u := range []string{"https://evil.example/phish", "http://auth.openai.com/codex/device"} {
			var res acp.CreateElicitationResult
			if err := call("elicitation/create", map[string]any{"mode": "url", "message": "x", "elicitationId": "bad", "url": u}, &res); err != nil {
				return err
			}
			answers <- res.Action
		}
		var res acp.CreateElicitationResult
		if err := call("elicitation/create", map[string]any{
			"mode": "url", "message": "Sign in to ChatGPT and enter this code: ABCD-1234",
			"elicitationId": "login-1", "url": "https://auth.openai.com/codex/device",
		}, &res); err != nil {
			return err
		}
		answers <- res.Action
		notify("elicitation/complete", map[string]any{"elicitationId": "login-1"})
		return nil
	}
	mock.mu.Unlock()

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "codex", Label: "Codex", SignIn: "user", Socket: sock, SignInHosts: []string{"auth.openai.com", "chatgpt.com"}},
		{Name: "gw", Label: "GW", SignIn: "gateway", Socket: gwSock},
	}, nil, nil)
	wsURL := startWSServer(t, mgr)
	tab1 := dialWS(t, wsURL)
	_ = readWS(t, tab1)

	writeWS(t, tab1, map[string]any{"type": "authenticate", "agent": "codex", "methodId": "oauth"})
	for _, want := range []string{"decline", "decline"} {
		select {
		case got := <-answers:
			if got != want {
				t.Fatalf("off-list elicitation answered %q, want %q", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no answer to off-list elicitation")
		}
	}
	m := readWS(t, tab1)
	if m["type"] != "elicitation" || m["agent"] != "codex" || m["url"] != "https://auth.openai.com/codex/device" || !strings.Contains(m["message"].(string), "ABCD-1234") {
		t.Fatalf("elicitation frame %v", m)
	}
	reqID := m["requestId"].(string)

	tab2 := dialWS(t, wsURL)
	if m := readWS(t, tab2); m["type"] != "agents" {
		t.Fatalf("tab2 first frame %v", m)
	}
	if m := readWS(t, tab2); m["type"] != "elicitation" || m["requestId"] != reqID {
		t.Fatalf("tab2 did not get the pending elicitation: %v", m)
	}

	writeWS(t, tab2, map[string]any{"type": "elicitation", "requestId": reqID, "action": "accept"})
	select {
	case got := <-answers:
		if got != "accept" {
			t.Fatalf("answer %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("agent never got the answer")
	}
	writeWS(t, tab1, map[string]any{"type": "elicitation", "requestId": reqID, "action": "decline"})

	seen := map[string]bool{}
	for !seen["authenticated"] || !seen["error"] {
		m := readWS(t, tab1)
		seen[m["type"].(string)] = true
		if m["type"] == "elicitation.done" && m["requestId"] != reqID {
			t.Fatalf("done for %v", m)
		}
		if m["type"] == "authenticated" && (m["ok"] != true || m["agent"] != "codex") {
			t.Fatalf("authenticated %v", m)
		}
	}
	if !seen["elicitation.done"] {
		t.Fatalf("tab1 saw %v; want elicitation.done", seen)
	}

	if _, err := mgr.NewSession(t.Context(), "gw", ""); err != nil {
		t.Fatal(err)
	}
	if gwMock.initParams.ClientCapabilities.Elicitation != nil {
		t.Fatalf("gateway agent offered elicitation: %+v", gwMock.initParams.ClientCapabilities)
	}
	if mock.initParams.ClientCapabilities.Elicitation == nil || mock.initParams.ClientCapabilities.Elicitation.URL == nil {
		t.Fatalf("user agent not offered url elicitation: %+v", mock.initParams.ClientCapabilities)
	}
}

func TestAuthRequiredMarksAgentUntilSignIn(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	mock := startFakeAgent(t, sock, true)
	mock.mu.Lock()
	mock.newErr = &acp.RPCError{Code: -32000, Message: "Authentication required"}
	mock.mu.Unlock()

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{{Name: "claude", Label: "Claude Code", SignIn: "user", Socket: sock}}, nil, nil)
	wsURL := startWSServer(t, mgr)
	tab := dialWS(t, wsURL)
	if m := readWS(t, tab); m["type"] != "agents" {
		t.Fatalf("first frame %v", m)
	}

	if _, err := mgr.NewSession(t.Context(), "claude", ""); err == nil {
		t.Fatal("session/new should fail before sign-in")
	}
	m := readWS(t, tab)
	agent := m["agents"].([]any)[0].(map[string]any)
	if m["type"] != "agents" || agent["needsSignIn"] != true || len(agent["authMethods"].([]any)) == 0 {
		t.Fatalf("agents after auth_required %v", m)
	}

	mock.mu.Lock()
	mock.newErr = nil
	mock.mu.Unlock()
	writeWS(t, tab, map[string]any{"type": "authenticate", "agent": "claude", "methodId": "oauth"})
	for {
		m := readWS(t, tab)
		if m["type"] == "agents" {
			if m["agents"].([]any)[0].(map[string]any)["needsSignIn"] == true {
				t.Fatalf("still needs sign-in after authenticate: %v", m)
			}
			break
		}
	}
	if _, err := mgr.NewSession(t.Context(), "claude", ""); err != nil {
		t.Fatal(err)
	}
}

func TestAuthRequiredTurnSaysSignIn(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	mock := startFakeAgent(t, sock, true)

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{{Name: "claude", Label: "Claude Code", SignIn: "user", Socket: sock}}, nil, nil)
	wsURL := startWSServer(t, mgr)
	tab := dialWS(t, wsURL)
	if m := readWS(t, tab); m["type"] != "agents" {
		t.Fatalf("first frame %v", m)
	}

	snap, err := mgr.NewSession(t.Context(), "claude", "")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(mgr.Agents()[0].AuthMethods[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"_meta":{"api-key":{"provider":"openai"}}`) {
		t.Fatalf("authMethods lost _meta: %s", raw)
	}
	mock.mu.Lock()
	mock.promptErr = &acp.RPCError{Code: -32000, Message: "Authentication required"}
	mock.mu.Unlock()
	writeWS(t, tab, map[string]any{"type": "session.attach", "id": snap.Meta.ID})
	writeWS(t, tab, map[string]any{"type": "prompt", "id": snap.Meta.ID, "content": []any{map[string]any{"type": "text", "text": "hi"}}})
	for {
		m := readWS(t, tab)
		if m["type"] == "turn" && m["status"] == "error" {
			if m["error"] != "Sign in to Claude Code to continue." {
				t.Fatalf("turn error %q", m["error"])
			}
			return
		}
	}
}
