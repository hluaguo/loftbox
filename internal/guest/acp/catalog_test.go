package acp_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
)

func TestNativeSessionsJoinTaskListAndReplayOnce(t *testing.T) {
	dir := t.TempDir()
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	peer := startFakeAgent(t, sock, true)
	workspace := filepath.Join(dir, "workspace")
	updated := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	peer.listHook = func(p acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError) {
		if p.Cwd != workspace {
			t.Errorf("list cwd %q", p.Cwd)
		}
		saved := acp.SessionInfo{SessionID: "saved/opaque", Cwd: workspace, Title: "Native report", UpdatedAt: updated.Format(time.RFC3339)}
		if p.Cursor == "" {
			return acp.ListSessionsResult{Sessions: []acp.SessionInfo{saved, {SessionID: "agent-s1", Cwd: workspace, Title: "Already here"}, {SessionID: "other-dir", Cwd: dir}}, NextCursor: "second"}, nil
		}
		if p.Cursor != "second" {
			t.Errorf("unexpected cursor %q", p.Cursor)
		}
		return acp.ListSessionsResult{Sessions: []acp.SessionInfo{saved}}, nil
	}
	peer.history = []json.RawMessage{json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Prior report"}}`)}
	agents := []setup.RuntimeAgent{{Name: "codex", Label: "Codex", SignIn: "gateway", Socket: sock}}
	mgr, store := newTestManagerAt(t, dir, agents, nil, nil)
	local, err := mgr.NewSession(t.Context(), "codex", "Local task")
	if err != nil {
		t.Fatal(err)
	}
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	if rows := readFrame(t, tab, "sessions")["sessions"].([]any); len(rows) != 1 {
		t.Fatalf("initial task list: %+v", rows)
	}
	rows := readFrame(t, tab, "sessions")["sessions"].([]any)
	if len(rows) != 2 || peer.loadCount.Load() != 0 {
		t.Fatalf("catalog: %+v, loaded %d", rows, peer.loadCount.Load())
	}
	var nativeID string
	for _, row := range rows {
		entry := row.(map[string]any)
		if entry["id"] != local.Meta.ID {
			nativeID = entry["id"].(string)
			if entry["title"] != "Native report" || entry["historyPending"] != true {
				t.Fatalf("native summary: %+v", entry)
			}
		}
	}
	if !strings.HasPrefix(nativeID, "native-") {
		t.Fatalf("native id %q", nativeID)
	}
	writeWS(t, tab, map[string]any{"type": "session.attach", "id": nativeID})
	readFrame(t, tab, "session")
	if frame := readFrame(t, tab, "update"); frame["replay"] != true {
		t.Fatalf("history was not replayed: %+v", frame)
	}
	readFrame(t, tab, "replay.done")
	log, err := store.Read(nativeID)
	if err != nil || len(log.Updates) != 1 || log.Meta.AgentSessionID != "saved/opaque" || !log.Meta.Imported || !log.Meta.Updated.Equal(updated) {
		t.Fatalf("import log: %+v, %v", log, err)
	}
	if _, err := mgr.AttachSession(nativeID, nil); err != nil || peer.loadCount.Load() != 1 {
		t.Fatalf("second attach: %v, load count %d", err, peer.loadCount.Load())
	}
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	if rows := readFrame(t, tab, "sessions")["sessions"].([]any); len(rows) != 2 {
		t.Fatalf("duplicate list: %+v", rows)
	}
	peer.mu.Lock()
	peer.promptHook = func(update func(any), _ func(string, any, any) error, params acp.PromptParams) (acp.PromptResult, error) {
		if params.SessionID != "saved/opaque" {
			t.Errorf("continued the wrong native session: %q", params.SessionID)
		}
		update(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": "Continued report"}})
		return acp.PromptResult{StopReason: "end_turn"}, nil
	}
	peer.mu.Unlock()
	if err := mgr.StartPrompt(nativeID, []json.RawMessage{json.RawMessage(`{"type":"text","text":"Continue"}`)}); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, _ := newTestManagerAt(t, dir, agents, nil, nil)
	snap, err := reopened.AttachSession(nativeID, nil)
	if err != nil || len(snap.Updates) != 3 || peer.loadCount.Load() != 1 || !strings.Contains(string(snap.Updates[2]), "Continued report") {
		t.Fatalf("restored import: %+v, %v", snap, err)
	}
}

func TestFailedNativeLoadLeavesNoPartialHistory(t *testing.T) {
	dir := t.TempDir()
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	peer := startFakeAgent(t, sock, true)
	peer.listHook = func(p acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError) {
		return acp.ListSessionsResult{Sessions: []acp.SessionInfo{{SessionID: "saved", Cwd: p.Cwd, Title: "Saved"}}}, nil
	}
	peer.history = []json.RawMessage{json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old"}}`)}
	peer.loadErr = &acp.RPCError{Code: -32603, Message: "load failed"}
	mgr, store := newTestManagerAt(t, dir, []setup.RuntimeAgent{{Name: "claude", Label: "Claude", SignIn: "gateway", Socket: sock}}, nil, nil)
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	readFrame(t, tab, "sessions")
	id := readFrame(t, tab, "sessions")["sessions"].([]any)[0].(map[string]any)["id"].(string)
	if _, err := mgr.AttachSession(id, nil); err == nil {
		t.Fatal("failed load reported success")
	}
	if _, err := os.Stat(filepath.Join(dir, "sessions", id+".jsonl")); !os.IsNotExist(err) {
		t.Fatalf("partial import was published: %v", err)
	}
	peer.mu.Lock()
	peer.loadErr = nil
	peer.mu.Unlock()
	if _, err := mgr.AttachSession(id, nil); err != nil {
		t.Fatal(err)
	}
	log, err := store.Read(id)
	if err != nil || len(log.Updates) != 1 {
		t.Fatalf("retry log: %+v, %v", log, err)
	}
}

func TestNativeCatalogDoesNotExposeSignInProbe(t *testing.T) {
	dir := t.TempDir()
	peer := startFakeAgent(t, filepath.Join(shortSockDir(t), "agent.sock"), true)
	peer.listHook = func(p acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError) {
		return acp.ListSessionsResult{Sessions: []acp.SessionInfo{{SessionID: "agent-s1", Cwd: p.Cwd, Title: "Internal probe"}, {SessionID: "saved", Cwd: p.Cwd, Title: "Saved task"}}}, nil
	}
	agents := []setup.RuntimeAgent{{Name: "claude", Label: "Claude", SignIn: "user", Socket: peer.sock}}
	mgr, _ := newTestManagerAt(t, dir, agents, nil, nil)
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "authenticate", "agent": "claude", "methodId": "oauth"})
	if auth := readFrame(t, tab, "authenticated"); auth["ok"] != true {
		t.Fatalf("sign-in probe failed: %+v", auth)
	}
	rows := readFrame(t, tab, "sessions")["sessions"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["title"] != "Saved task" {
		t.Fatalf("sign-in probe leaked into task list: %+v", rows)
	}
	if err := mgr.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, _ := newTestManagerAt(t, dir, agents, nil, nil)
	tab = dialWS(t, startWSServer(t, reopened))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	readFrame(t, tab, "sessions")
	rows = readFrame(t, tab, "sessions")["sessions"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["title"] != "Saved task" {
		t.Fatalf("sign-in probe returned after restart: %+v", rows)
	}
}

func TestNativeSessionIdentityIncludesAgent(t *testing.T) {
	dir := t.TempDir()
	sockets := shortSockDir(t)
	var agents []setup.RuntimeAgent
	for _, name := range []string{"claude", "codex"} {
		peer := startFakeAgent(t, filepath.Join(sockets, name+".sock"), true)
		peer.mu.Lock()
		peer.listHook = func(p acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError) {
			return acp.ListSessionsResult{Sessions: []acp.SessionInfo{{SessionID: "same-native-id", Cwd: p.Cwd, Title: name}}}, nil
		}
		peer.mu.Unlock()
		agents = append(agents, setup.RuntimeAgent{Name: name, Label: name, SignIn: "gateway", Socket: peer.sock})
	}
	mgr, _ := newTestManagerAt(t, dir, agents, nil, nil)
	tab := dialWS(t, startWSServer(t, mgr))
	readFrame(t, tab, "agents")
	writeWS(t, tab, map[string]any{"type": "sessions.list"})
	var rows []any
	for range 3 {
		rows = readFrame(t, tab, "sessions")["sessions"].([]any)
		if len(rows) == 2 {
			break
		}
	}
	if len(rows) != 2 || rows[0].(map[string]any)["id"] == rows[1].(map[string]any)["id"] {
		t.Fatalf("native ids from different agents collided: %+v", rows)
	}
}
