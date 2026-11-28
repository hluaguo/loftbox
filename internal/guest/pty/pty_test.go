package pty_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/guest/pty"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
)

func shortSockDir(t *testing.T) string {
	t.Helper()
	d, err := os.MkdirTemp("", "pty-")
	if err != nil {
		t.Fatal(err)
	}
	if len(d) > 70 {
		_ = os.RemoveAll(d)
		d, err = os.MkdirTemp("/tmp", "pty-")
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(d) })
	return d
}

func TestTerminalPTYAndWebSocket(t *testing.T) {
	sockPath := filepath.Join(shortSockDir(t), "term.sock")
	ln, err := addr.ListenUnix(t.Context(), sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				_ = pty.Run(t.Context(), conn, conn, "/bin/sh")
			}()
		}
	}()

	var inputs atomic.Int32
	term := &pty.Terminal{
		Socket:  sockPath,
		OnInput: func(time.Time) { inputs.Add(1) },
		Clock:   clock.Real{},
	}
	srv := httptest.NewServer(http.HandlerFunc(term.ServeWS))
	defer srv.Close()

	ws, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()

	if err := ws.Write(t.Context(), websocket.MessageText, []byte(`{"type":"resize","cols":120,"rows":40}`)); err != nil {
		t.Fatal(err)
	}

	if err := ws.Write(t.Context(), websocket.MessageText, []byte(`{"type":"input","data":"printf '__PTY_OK_%s__\\n' \"$(stty size)\"\n"}`)); err != nil {
		t.Fatal(err)
	}

	var out strings.Builder
	deadline := time.After(5 * time.Second)
	for !strings.Contains(out.String(), "__PTY_OK_40 120__") {
		select {
		case <-deadline:
			t.Fatalf("timed out waiting for pty output, got %q", out.String())
		default:
			_, data, err := ws.Read(t.Context())
			if err != nil {
				t.Fatalf("ws read: %v (output=%q)", err, out.String())
			}
			out.Write(data)
		}
	}
	if got := inputs.Load(); got != 1 {
		t.Fatalf("input counter = %d, want 1 (resize must not count)", got)
	}
}

func TestExecTerminalRunsArgsAndReportsExit(t *testing.T) {
	sockPath := filepath.Join(shortSockDir(t), "auth.sock")
	ln, err := addr.ListenUnix(t.Context(), sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_ = pty.RunExec(t.Context(), conn, conn, []string{"/bin/sh", "-c"})
	}()

	exits := make(chan [2]int, 1)
	term := &pty.Terminal{
		Socket: sockPath,
		Exec:   &pty.Exec{Args: []string{`printf '__AUTH_%s__\n' "$LOGIN_MODE"; exit 3`}, Env: map[string]string{"LOGIN_MODE": "claudeai"}},
		OnExit: func(code int, exited bool) {
			ok := 0
			if exited {
				ok = 1
			}
			exits <- [2]int{code, ok}
		},
	}
	srv := httptest.NewServer(http.HandlerFunc(term.ServeWS))
	defer srv.Close()
	ws, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()

	var out strings.Builder
	for {
		_, data, err := ws.Read(t.Context())
		if err != nil {
			break
		}
		out.Write(data)
	}
	if !strings.Contains(out.String(), "__AUTH_claudeai__") {
		t.Fatalf("output %q", out.String())
	}
	select {
	case got := <-exits:
		if got != [2]int{3, 1} {
			t.Fatalf("exit %v, want code 3 reported", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("OnExit not called")
	}
}

func TestExecTerminalRefusesMissingExecFrame(t *testing.T) {
	sockPath := filepath.Join(shortSockDir(t), "auth.sock")
	ln, err := addr.ListenUnix(t.Context(), sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	errc := make(chan error, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			errc <- err
			return
		}
		defer conn.Close()
		errc <- pty.RunExec(t.Context(), conn, conn, []string{"/bin/sh", "-c"})
	}()
	term := &pty.Terminal{Socket: sockPath}
	srv := httptest.NewServer(http.HandlerFunc(term.ServeWS))
	defer srv.Close()
	ws, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if err := ws.Write(t.Context(), websocket.MessageBinary, []byte("id\n")); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-errc:
		if err == nil || !strings.Contains(err.Error(), "want exec") {
			t.Fatalf("RunExec err = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RunExec did not refuse")
	}
}
