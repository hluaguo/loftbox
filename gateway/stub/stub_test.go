package stub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStubSelectsNamedToolAndArgs(t *testing.T) {
	srv := New()
	h := srv.Handler()
	reqBody := map[string]any{
		"model": "claude-sonnet-4-6",
		"messages": []any{
			map[string]any{"role": "user", "content": `Click [stub-tool:computer_left_click] [stub-args:{"x":10,"y":20}]`},
		},
		"tools": []any{
			map[string]any{"name": "read", "input_schema": map[string]any{"type": "object"}},
			map[string]any{"name": "mcp__loftd__computer_left_click", "input_schema": map[string]any{"type": "object"}},
		},
	}
	raw, _ := json.Marshal(reqBody)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/messages", bytes.NewReader(raw))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type  string         `json:"type"`
			Name  string         `json:"name"`
			Input map[string]any `json:"input"`
		} `json:"content"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.StopReason != "tool_use" || len(resp.Content) != 1 {
		t.Fatalf("unexpected resp: %+v", resp)
	}
	if resp.Content[0].Name != "mcp__loftd__computer_left_click" {
		t.Fatalf("tool name = %q", resp.Content[0].Name)
	}
	if resp.Content[0].Input["x"] != float64(10) || resp.Content[0].Input["y"] != float64(20) {
		t.Fatalf("tool input = %v", resp.Content[0].Input)
	}
}

func TestStubMultiTurnStickyToolResultAndExplicitOverride(t *testing.T) {
	srv := New()
	h := srv.Handler()
	tools := []any{
		map[string]any{"type": "function", "function": map[string]any{"name": "read"}},
		map[string]any{"type": "function", "function": map[string]any{"name": "computer_screenshot"}},
	}
	base := []any{
		map[string]any{"role": "user", "content": "turn 1"},
		map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"id": "call_stub", "type": "function", "function": map[string]any{"name": "read", "arguments": "{}"}}}},
		map[string]any{"role": "tool", "tool_call_id": "call_stub", "content": "ok"},
		map[string]any{"role": "assistant", "content": ToolResultReply},
	}

	post := func(msgs []any) map[string]any {
		raw, _ := json.Marshal(map[string]any{"model": "gpt-5.4", "messages": msgs, "tools": tools})
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", bytes.NewReader(raw))
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	plain := post(append(append([]any{}, base...), map[string]any{"role": "user", "content": "repeat the same prefix"}))
	plainChoice := plain["choices"].([]any)[0].(map[string]any)
	if plainChoice["finish_reason"] != "stop" {
		t.Fatalf("expected sticky stop on follow-up without [stub-tool:], got %v", plain)
	}
	if plainChoice["message"].(map[string]any)["content"] != ToolResultReply {
		t.Fatalf("expected ToolResultReply, got %v", plainChoice)
	}

	override := post(append(append([]any{}, base...), map[string]any{"role": "user", "content": "turn 2 [stub-tool:computer_screenshot]"}))
	overChoice := override["choices"].([]any)[0].(map[string]any)
	if overChoice["finish_reason"] != "tool_calls" {
		t.Fatalf("expected tool_calls with explicit [stub-tool:], got %v", override)
	}
	tc := overChoice["message"].(map[string]any)["tool_calls"].([]any)[0].(map[string]any)
	if tc["function"].(map[string]any)["name"] != "computer_screenshot" {
		t.Fatalf("expected computer_screenshot, got %v", tc)
	}
}

func TestTextOnlyStubNeverRequestsTools(t *testing.T) {
	h := NewTextOnly().Handler()
	for _, tc := range []struct {
		path string
		body string
	}{
		{"/v1/chat/completions", `{"model":"stub","messages":[{"role":"user","content":"[stub-tool:shell]"}],"tools":[{"type":"function","function":{"name":"shell"}}]}`},
		{"/v1/messages", `{"model":"stub","messages":[{"role":"user","content":"[stub-tool:shell]"}],"tools":[{"name":"shell","input_schema":{"type":"object"}}]}`},
		{"/v1/responses", `{"model":"stub","input":[{"role":"user","content":"[stub-tool:shell]"}],"tools":[{"type":"function","name":"shell"}]}`},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		h.ServeHTTP(rec, req)
		raw := rec.Body.String()
		if rec.Code != http.StatusOK || !strings.Contains(raw, TextReply) || strings.Contains(raw, "tool_calls") || strings.Contains(raw, "tool_use") || strings.Contains(raw, "function_call") {
			t.Fatalf("text-only %s: %d %s", tc.path, rec.Code, raw)
		}
	}
}
