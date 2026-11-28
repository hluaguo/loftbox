package acp_test

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
)

type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *logBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newLoggingManager(t *testing.T, agents []setup.RuntimeAgent, log *slog.Logger) (*acp.Manager, string) {
	t.Helper()
	dir := t.TempDir()
	sessDir := filepath.Join(dir, "sessions")
	if err := os.MkdirAll(sessDir, 0o700); err != nil {
		t.Fatalf("mkdir sessions: %v", err)
	}
	root, err := confined.Open(sessDir)
	if err != nil {
		t.Fatalf("confined sessions: %v", err)
	}
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	mgr, err := acp.NewManager(t.Context(), acp.Config{
		Agents:       agents,
		DefaultAgent: agents[0].Name,
		WorkspaceDir: filepath.Join(dir, "workspace"),
		Sessions:     store,
		Clock:        clock.Real{},
		Log:          log,
	})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	return mgr, sessDir
}

func TestSessionLogWriteFailureWarnsAndTheTurnFinishes(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "agent.sock")
	startFakeAgent(t, sock, false)
	logs := &logBuffer{}
	mgr, sessDir := newLoggingManager(t, []setup.RuntimeAgent{{
		Name:   "loft",
		Label:  "Loft",
		SignIn: "gateway",
		Socket: sock,
	}}, slog.New(slog.NewJSONHandler(logs, &slog.HandlerOptions{Level: slog.LevelWarn})))

	c := dialWS(t, startWSServer(t, mgr))
	_ = readFrame(t, c, "agents")
	writeWS(t, c, map[string]any{"type": "session.new", "agent": "loft", "title": "log writes"})
	id, _ := readFrame(t, c, "session")["id"].(string)
	if id == "" {
		t.Fatal("session.new returned no id")
	}
	if err := os.RemoveAll(sessDir); err != nil {
		t.Fatalf("remove sessions dir: %v", err)
	}

	writeWS(t, c, map[string]any{"type": "prompt", "id": id, "content": []map[string]any{{"type": "text", "text": "hello"}}})
	var closed wsMsg
	for range 32 {
		m := readWS(t, c)
		if m["type"] == "turn" && m["status"] != "started" {
			closed = m
			break
		}
	}
	if closed == nil {
		t.Fatal("no closing turn frame")
	}
	if closed["status"] != "finished" {
		t.Fatalf("a failed session-log write ended the turn as %q: %v", closed["status"], closed)
	}

	ops := map[string]map[string]any{}
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		if line == "" {
			continue
		}
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line %q is not json: %v", line, err)
		}
		if rec["level"] != "WARN" || rec["msg"] != "session log write failed" || rec["session"] != id {
			continue
		}
		op, _ := rec["op"].(string)
		ops[op] = rec
	}
	for _, want := range []string{"prompt", "update", "turn"} {
		rec, ok := ops[want]
		if !ok {
			t.Fatalf("no warning for the %q write of session %s; logged:\n%s", want, id, logs.String())
		}
		if msg, _ := rec["err"].(string); msg == "" {
			t.Fatalf("%q warning carries no error: %v", want, rec)
		}
		if clause, _ := rec["consequence"].(string); !strings.Contains(clause, "replayed") {
			t.Fatalf("%q warning does not say the session may stop replaying: %v", want, rec)
		}
	}
}
