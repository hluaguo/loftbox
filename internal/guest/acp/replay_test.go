package acp_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
)

func TestWorkspaceBatchedReplayMatchesIndividualFrames(t *testing.T) {
	dir := t.TempDir()
	mgr, store := newTestManagerAt(t, dir, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: filepath.Join(dir, "agent.sock")},
	}, nil, nil)
	now := time.Now().UTC()
	meta := acp.SessionMeta{ID: "batched", Agent: "loft-agent", AgentSessionID: "native", Title: "History", Created: now, Updated: now}
	if err := store.Create(meta, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	for i := range 140 {
		content := fmt.Sprint(i)
		if i == 65 {
			content = strings.Repeat("x", 257<<10)
		}
		update := json.RawMessage(fmt.Sprintf(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":%q}}`, content))
		if err := store.AppendUpdate(meta.ID, now, update); err != nil {
			t.Fatal(err)
		}
	}
	url := startWSServer(t, mgr)
	readHistory := func(batched bool) []any {
		t.Helper()
		c := dialWS(t, url)
		c.SetReadLimit(1 << 20)
		_ = readWS(t, c)
		writeWS(t, c, map[string]any{"type": "session.attach", "id": meta.ID, "batchReplay": batched})
		if header := readWS(t, c); header["type"] != "session" {
			t.Fatalf("missing session header: %v", header["type"])
		}
		var history []any
		batches := 0
		for {
			msg := readWS(t, c)
			switch msg["type"] {
			case "replay.done":
				if len(history) != 140 || (batches > 0) != batched {
					t.Fatalf("batched=%v received %d events in %d batches", batched, len(history), batches)
				}
				return history
			case "replay.batch":
				events := msg["events"].([]any)
				if len(events) < 2 || len(events) > 64 {
					t.Fatalf("unexpected batch size %d", len(events))
				}
				batches++
				history = append(history, events...)
			case "update":
				history = append(history, map[string]any(msg))
			default:
				t.Fatalf("unexpected replay frame %v", msg["type"])
			}
		}
	}
	if !reflect.DeepEqual(readHistory(false), readHistory(true)) {
		t.Fatal("grouping a replay changed the events or their order")
	}
}

func TestWorkspaceAttachRetainsTurnOutcome(t *testing.T) {
	cases := []struct {
		name       string
		stopReason string
		turnError  string
	}{
		{name: "error", turnError: "provider failed while writing report"},
		{name: "cancelled", stopReason: "cancelled"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			mgr, store := newTestManagerAt(t, dir, []setup.RuntimeAgent{
				{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: filepath.Join(dir, "agent.sock")},
			}, nil, nil)
			created := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
			meta := acp.SessionMeta{
				ID: "review-history", Agent: "loft-agent", AgentSessionID: "agent-review",
				Title: "Write report", Created: created, Updated: created,
			}
			if err := store.Create(meta, nil, nil, nil); err != nil {
				t.Fatal(err)
			}
			if err := store.AppendUpdate(meta.ID, created, json.RawMessage(`{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"Write report"}}`)); err != nil {
				t.Fatal(err)
			}
			if err := store.AppendUpdate(meta.ID, created.Add(time.Second), json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Drafting"}}`)); err != nil {
				t.Fatal(err)
			}
			if err := store.AppendTurn(meta.ID, created.Add(2*time.Second), tc.stopReason, tc.turnError); err != nil {
				t.Fatal(err)
			}
			logfile, err := os.ReadFile(filepath.Join(dir, "sessions", meta.ID+".jsonl"))
			if err != nil {
				t.Fatal(err)
			}
			wantOutcome := tc.turnError
			if wantOutcome == "" {
				wantOutcome = tc.stopReason
			}
			if !strings.Contains(string(logfile), `"type":"turn"`) || !strings.Contains(string(logfile), wantOutcome) {
				t.Fatalf("turn outcome not persisted: %s", logfile)
			}

			snapshot, err := mgr.AttachSession(meta.ID, nil)
			if err != nil {
				t.Fatal(err)
			}
			if len(snapshot.Events) != 3 || snapshot.Events[2].Status != tc.name {
				t.Fatalf("snapshot omitted saved turn outcome: %+v", snapshot.Events)
			}
			c := dialWS(t, startWSServer(t, mgr))
			if m := readWS(t, c); m["type"] != "agents" {
				t.Fatalf("expected agents frame, got %v", m)
			}
			writeWS(t, c, map[string]any{"type": "session.attach", "id": meta.ID})
			writeWS(t, c, map[string]any{"type": "sessions.list"})
			outcomeSeen := false
			listSeen := false
			for range 10 {
				frame := readWS(t, c)
				if frame["type"] == "sessions" {
					listSeen = true
					break
				}
				if frame["type"] == "turn" && frame["replay"] == true && frame["status"] == tc.name &&
					(tc.turnError == "" || frame["error"] == tc.turnError) {
					outcomeSeen = true
				}
			}
			if !listSeen {
				t.Fatal("expected sessions.list sentinel after replay")
			}
			if !outcomeSeen {
				t.Fatalf("session.attach replay omitted persisted %s outcome %q", tc.name, wantOutcome)
			}
		})
	}
}

func TestWorkspaceDetachedSubscribersReceiveSessionSummaries(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	startFakeAgent(t, sock, true)
	mgr, _ := newTestManager(t, []setup.RuntimeAgent{{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock}}, nil, nil)
	url := startWSServer(t, mgr)
	creator := dialWS(t, url)
	observer := dialWS(t, url)
	_ = readWS(t, creator)
	_ = readWS(t, observer)

	writeWS(t, observer, map[string]any{"type": "sessions.list", "requestId": "initial-list"})
	list := readWS(t, observer)
	sessions, ok := list["sessions"].([]any)
	if list["type"] != "sessions" || list["requestId"] != "initial-list" || !ok || len(sessions) != 0 {
		t.Fatalf("expected empty sessions array, got %+v", list)
	}

	writeWS(t, creator, map[string]any{"type": "session.new", "agent": "loft-agent", "title": "Review notes", "requestId": "create-notes"})
	created := readWS(t, creator)
	if created["type"] != "session" || created["requestId"] != "create-notes" {
		t.Fatalf("expected correlated session creation, got %+v", created)
	}
	id := created["id"].(string)
	var summary map[string]any
	for range 4 {
		frame := readWS(t, observer)
		if frame["type"] == "session.summary" {
			summary, _ = frame["summary"].(map[string]any)
			break
		}
	}
	if summary["id"] != id || summary["busy"] != false {
		t.Fatalf("detached observer missed creation: %+v", summary)
	}

	writeWS(t, creator, map[string]any{"type": "prompt", "id": id, "content": "Review notes", "requestId": "prompt-notes"})
	for _, want := range []string{"started", "finished"} {
		event := readWS(t, observer)
		if event["type"] != "turn" || event["status"] != want {
			t.Fatalf("detached observer expected %s, got %+v", want, event)
		}
		if want == "started" && event["requestId"] != "prompt-notes" {
			t.Fatalf("prompt acknowledgement lacks request ID: %+v", event)
		}
		summary, _ := event["summary"].(map[string]any)
		if summary["id"] != id || summary["busy"] != (want == "started") {
			t.Fatalf("incorrect detached summary: %+v", event)
		}
	}
}

func TestWorkspaceReplaysResolvedPermission(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)
	mock.promptHook = func(_ func(any), callClient func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		var out acp.RequestPermissionResult
		err := callClient("session/request_permission", acp.RequestPermissionParams{
			SessionID: "agent-s1",
			ToolCall:  json.RawMessage(`{"toolCallId":"tc1","title":"Save report","kind":"edit"}`),
			Options:   []acp.PermissionOption{{OptionID: "allow", Name: "Allow", Kind: "allow_once"}},
		}, &out)
		return acp.PromptResult{StopReason: "end_turn"}, err
	}
	mgr, _ := newTestManager(t, []setup.RuntimeAgent{{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock}}, nil, nil)
	url := startWSServer(t, mgr)
	c := dialWS(t, url)
	_ = readWS(t, c)
	writeWS(t, c, map[string]any{"type": "session.new"})
	id := readWS(t, c)["id"].(string)
	writeWS(t, c, map[string]any{"type": "prompt", "id": id, "content": "Save report"})
	var requestID string
	for range 6 {
		frame := readWS(t, c)
		if frame["type"] == "permission" {
			requestID = frame["requestId"].(string)
			break
		}
	}
	if requestID == "" {
		t.Fatal("missing permission")
	}
	writeWS(t, c, map[string]any{"type": "permission", "id": id, "requestId": requestID, "optionId": "allow"})
	for range 6 {
		frame := readWS(t, c)
		if frame["type"] == "turn" && frame["status"] == "finished" {
			break
		}
	}
	reloaded := dialWS(t, url)
	_ = readWS(t, reloaded)
	writeWS(t, reloaded, map[string]any{"type": "session.attach", "id": id})
	header := readWS(t, reloaded)
	if header["pendingPermission"] != nil {
		t.Fatalf("answered permission still pending: %+v", header)
	}
	seenPrompt, seenOutcome := false, false
	for range 10 {
		frame := readWS(t, reloaded)
		if frame["type"] == "replay.done" {
			break
		}
		if frame["requestId"] != requestID || frame["replay"] != true {
			continue
		}
		if frame["type"] == "permission" {
			seenPrompt = true
		} else if frame["type"] == "permission.resolved" {
			out, _ := frame["outcome"].(map[string]any)
			seenOutcome = out["outcome"] == "selected" && out["optionId"] == "allow"
		}
	}
	if !seenPrompt || !seenOutcome {
		t.Fatalf("replay lost approval history: prompt=%t outcome=%t", seenPrompt, seenOutcome)
	}
}

func TestWorkspaceAttachLargeHistoryDoesNotOverflowLiveQueue(t *testing.T) {
	dir := t.TempDir()
	mgr, store := newTestManagerAt(t, dir, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: filepath.Join(dir, "agent.sock")},
	}, nil, nil)
	now := time.Now()
	meta := acp.SessionMeta{ID: "long-history", Agent: "loft-agent", AgentSessionID: "long-agent", Title: "Long streaming conversation", Created: now, Updated: now}
	if err := store.Create(meta, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	const count = 12000
	update := json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"` + strings.Repeat("x", 512) + `"}}`)
	for range count {
		if err := store.AppendUpdate(meta.ID, now, update); err != nil {
			t.Fatal(err)
		}
	}
	c := dialWS(t, startWSServer(t, mgr))
	readFrame(t, c, "agents")
	writeWS(t, c, map[string]any{"type": "session.attach", "id": meta.ID})
	// A browser can pause briefly while laying out a long conversation. Replay
	// must apply backpressure instead of filling the bounded live-event queue.
	time.Sleep(100 * time.Millisecond)
	seen := 0
	for {
		frame := readWS(t, c)
		if frame["type"] == "replay.done" {
			break
		}
		if frame["type"] == "update" && frame["replay"] == true {
			seen++
		}
	}
	if seen != count {
		t.Fatalf("replayed %d updates, want %d", seen, count)
	}
	writeWS(t, c, map[string]any{"type": "sessions.list", "requestId": "still-live"})
	if frame := readFrame(t, c, "sessions"); frame["requestId"] != "still-live" {
		t.Fatalf("connection did not remain usable: %v", frame)
	}
}
