package acp_test

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
)

func TestWSAcceptsAPromptLargerThan32KiB(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)

	prompts := make(chan int, 1)
	mock.promptHook = func(_ func(any), _ func(string, any, any) error, p acp.PromptParams) (acp.PromptResult, error) {
		total := 0
		for _, block := range p.Prompt {
			total += len(block)
		}
		prompts <- total
		return acp.PromptResult{StopReason: "end_turn"}, nil
	}

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock},
	}, nil, nil)
	conn := dialWS(t, startWSServer(t, mgr))
	if m := readWS(t, conn); m["type"] != "agents" {
		t.Fatalf("expected agents frame, got %+v", m)
	}
	writeWS(t, conn, map[string]any{"type": "session.new"})
	sess := readWS(t, conn)
	if sess["type"] != "session" {
		t.Fatalf("expected session frame, got %+v", sess)
	}
	sid := sess["session"].(map[string]any)["id"].(string)

	text := strings.Repeat("log line\n", 40<<10)
	writeWS(t, conn, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": []map[string]any{{"type": "text", "text": text}},
	})

	select {
	case size := <-prompts:
		if size < len(text) {
			t.Fatalf("agent received %d bytes of prompt, want at least %d", size, len(text))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the agent never saw the prompt: the workspace socket dropped a body over 32 KiB")
	}
}
