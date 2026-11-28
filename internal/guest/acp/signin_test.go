package acp_test

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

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
