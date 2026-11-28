package acp_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
)

func TestCloseWaitsForThePromptTurn(t *testing.T) {
	dir := t.TempDir()
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)

	entered := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	releaseNow := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(releaseNow)
	mock.promptHook = func(_ func(any), _ func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		close(entered)
		<-release
		return acp.PromptResult{StopReason: "end_turn"}, nil
	}

	mgr, _ := newTestManagerAt(t, dir, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock},
	}, nil, nil)
	snap, err := mgr.NewSession(t.Context(), "loft-agent", "")
	if err != nil {
		t.Fatalf("new session: %v", err)
	}
	if err := mgr.StartPrompt(snap.Meta.ID, []json.RawMessage{json.RawMessage(`{"type":"text","text":"hi"}`)}); err != nil {
		t.Fatalf("start prompt: %v", err)
	}
	<-entered

	closed := make(chan error, 1)
	go func() { closed <- mgr.Close() }()
	select {
	case err := <-closed:
		t.Fatalf("Close returned (%v) while the prompt turn was still running: a teardown would race the turn write", err)
	case <-time.After(100 * time.Millisecond):
	}

	releaseNow()
	select {
	case err := <-closed:
		if err != nil {
			t.Fatalf("close: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Close did not return after the prompt turn finished")
	}

	logPath := filepath.Join(dir, "sessions", snap.Meta.ID+".jsonl")
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read session log: %v", err)
	}
	if !strings.Contains(string(data), `"stopReason":"end_turn"`) {
		t.Fatalf("Close returned before the turn was appended; log:\n%s", data)
	}

	size := int64(len(data))
	deadline := time.Now().Add(200 * time.Millisecond)
	for time.Now().Before(deadline) {
		info, serr := os.Stat(logPath)
		if serr != nil {
			t.Fatalf("stat session log: %v", serr)
		}
		if info.Size() != size {
			t.Fatalf("the manager wrote to %s after Close returned: a teardown would race that write", filepath.Base(logPath))
		}
		select {
		case <-time.After(time.Millisecond):
		case <-t.Context().Done():
			t.Fatalf("the manager did not settle after Close returned")
		}
	}

	if err := mgr.StartPrompt(snap.Meta.ID, []json.RawMessage{json.RawMessage(`{"type":"text","text":"again"}`)}); err == nil {
		t.Fatal("StartPrompt succeeded after Close")
	}
}
