package gateway_test

import (
	"bufio"
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/tenant"
)

var alice = tenant.Derive("https://idp.test", "alice")

var bob = tenant.Derive("https://idp.test", "bob")

var price = &gateway.Cost{Input: 1, Output: 2, CacheRead: 0.1, CacheWrite: 1.25}

type harness struct {
	t         *testing.T
	gw        *gateway.Gateway
	inference *httptest.Server
	control   *httptest.Server
	stub      *stub.Stub
	clock     *clock.Fake
	admin     string
	egress    string
	upstream  string
	db        string
	logs      *logBuffer
}

type logBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func newHarness(t *testing.T, mutate ...func(*gateway.Config)) *harness {
	t.Helper()
	st := stub.New()
	upstream := httptest.NewServer(st.Handler())
	t.Cleanup(upstream.Close)
	dir := t.TempDir()
	write := func(name, value string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(value+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("provider-acme", "sk-upstream-acme")
	cfg := gateway.Config{
		DB:              filepath.Join(dir, "gateway.db"),
		SecretsDir:      dir,
		AdminTokenFile:  write("admin", "admin-token"),
		EgressTokenFile: write("egress", "egress-token"),
		GuestURL:        "http://gateway.internal",
		Providers: []gateway.Provider{
			{Name: "stub", Keyless: true, Models: []gateway.Model{
				{ID: "stub-completions", API: gateway.Completions, BaseURL: upstream.URL + "/v1", Cost: price, ContextWindow: 1000, MaxTokens: 100, Capabilities: &gateway.Capabilities{Reasoning: new(bool), Input: []string{"text"}}},
				{ID: "stub-responses", API: gateway.Responses, BaseURL: upstream.URL + "/v1", Cost: price, ContextWindow: 1000, MaxTokens: 100},
				{ID: "stub-messages", API: gateway.Messages, BaseURL: upstream.URL, Cost: price, ContextWindow: 1000, MaxTokens: 100},
				{ID: "stub-unpriced", API: gateway.Completions, BaseURL: upstream.URL + "/v1"},
			}},
			{Name: "acme", Models: []gateway.Model{
				{ID: "acme-chat", API: gateway.Completions, BaseURL: upstream.URL + "/v1", Cost: price},
				{ID: "acme-claude", API: gateway.Messages, BaseURL: upstream.URL, Cost: price},
			}},
			{Name: "nokey", Models: []gateway.Model{{ID: "nokey-chat", API: gateway.Completions, BaseURL: upstream.URL, Cost: price}}},
		},
		Defaults: gateway.Defaults{Models: []string{"stub-messages", "stub-completions", "stub-responses", "acme-chat", "acme-claude", "nokey-chat", "stub-unpriced"}, BudgetUSD: 10, BudgetReset: gateway.Monthly, RPM: 600},
		Egress:   gateway.EgressPolicy{Mode: gateway.Denylist, Rules: []gateway.EgressRule{}},
	}
	for _, m := range mutate {
		m(&cfg)
	}
	fake := clock.NewFake(time.Date(2026, 3, 30, 12, 0, 0, 0, time.UTC))
	logs := &logBuffer{}
	gw, err := gateway.New(t.Context(), cfg, gateway.Options{Clock: fake, Log: slog.New(slog.NewTextHandler(logs, nil)), Prices: &gateway.Prices{}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gw.Close() })
	h := &harness{t: t, gw: gw, stub: st, clock: fake, admin: "admin-token", egress: "egress-token", upstream: upstream.URL, db: cfg.DB, logs: logs}
	h.inference = httptest.NewServer(gw.Inference())
	h.control = httptest.NewServer(gw.Control())
	t.Cleanup(h.inference.Close)
	t.Cleanup(h.control.Close)
	return h
}

func (h *harness) do(srv *httptest.Server, method, path, token string, body any, header ...string) (*http.Response, []byte) {
	h.t.Helper()
	var r io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		r = strings.NewReader(b)
	default:
		data, err := json.Marshal(b)
		if err != nil {
			h.t.Fatal(err)
		}
		r = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(h.t.Context(), method, srv.URL+path, r)
	if err != nil {
		h.t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp, data
}

func (h *harness) key(id tenant.ID) string {
	h.t.Helper()
	resp, body := h.do(h.control, "POST", "/control/keys/"+string(id), h.admin, nil)
	if resp.StatusCode != http.StatusOK || len(body) < 40 {
		h.t.Fatalf("issue key: %d %s", resp.StatusCode, body)
	}
	return string(body)
}

func (h *harness) requests(id tenant.ID) []gateway.Request {
	h.t.Helper()
	resp, body := h.do(h.control, "GET", "/control/requests?tenant="+string(id), h.admin, nil)
	if resp.StatusCode != http.StatusOK {
		h.t.Fatalf("requests: %d %s", resp.StatusCode, body)
	}
	var out []gateway.Request
	if err := json.Unmarshal(body, &out); err != nil {
		h.t.Fatal(err)
	}
	return out
}

type format struct {
	api      gateway.API
	path     string
	model    string
	first    func(model string, stream bool) map[string]any
	followUp func(model string) map[string]any
}

var formats = []format{
	{
		api: gateway.Completions, path: "/v1/chat/completions", model: "stub-completions",
		first: func(model string, stream bool) map[string]any {
			return map[string]any{"model": model, "stream": stream, "messages": []any{map[string]any{"role": "system", "content": "be brief"}, map[string]any{"role": "user", "content": "list files"}},
				"tools": []any{map[string]any{"type": "function", "function": map[string]any{"name": "ls", "parameters": map[string]any{"type": "object"}}}}}
		},
		followUp: func(model string) map[string]any {
			return map[string]any{"model": model, "stream": true, "messages": []any{
				map[string]any{"role": "system", "content": "be brief"}, map[string]any{"role": "user", "content": "list files"},
				map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"id": "call_stub", "type": "function", "function": map[string]any{"name": "ls", "arguments": "{}"}}}},
				map[string]any{"role": "tool", "tool_call_id": "call_stub", "content": "a.txt"},
			}, "tools": []any{map[string]any{"type": "function", "function": map[string]any{"name": "ls"}}}}
		},
	},
	{
		api: gateway.Responses, path: "/v1/responses", model: "stub-responses",
		first: func(model string, stream bool) map[string]any {
			return map[string]any{"model": model, "stream": stream, "instructions": "be brief", "input": []any{map[string]any{"role": "user", "content": "list files"}},
				"tools": []any{map[string]any{"type": "function", "name": "ls", "parameters": map[string]any{"type": "object"}}}}
		},
		followUp: func(model string) map[string]any {
			return map[string]any{"model": model, "stream": true, "input": []any{
				map[string]any{"role": "user", "content": "list files"},
				map[string]any{"type": "function_call", "call_id": "call_stub", "name": "ls", "arguments": "{}"},
				map[string]any{"type": "function_call_output", "call_id": "call_stub", "output": "a.txt"},
			}, "tools": []any{map[string]any{"type": "function", "name": "ls"}}}
		},
	},
	{
		api: gateway.Messages, path: "/v1/messages", model: "stub-messages",
		first: func(model string, stream bool) map[string]any {
			return map[string]any{"model": model, "stream": stream, "max_tokens": 100, "system": []any{map[string]any{"type": "text", "text": "be brief", "cache_control": map[string]any{"type": "ephemeral"}}},
				"messages": []any{map[string]any{"role": "user", "content": "list files"}},
				"tools":    []any{map[string]any{"name": "ls", "input_schema": map[string]any{"type": "object"}}}}
		},
		followUp: func(model string) map[string]any {
			return map[string]any{"model": model, "stream": true, "max_tokens": 100, "messages": []any{
				map[string]any{"role": "user", "content": "list files"},
				map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "tool_use", "id": "toolu_stub", "name": "ls", "input": map[string]any{}}}},
				map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": "toolu_stub", "content": "a.txt"}}},
			}, "tools": []any{map[string]any{"name": "ls", "input_schema": map[string]any{"type": "object"}}}}
		},
	},
}

func sseData(t *testing.T, body []byte) []string {
	t.Helper()
	var out []string
	sc := bufio.NewScanner(bytes.NewReader(body))
	for sc.Scan() {
		if d, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
			out = append(out, d)
		}
	}
	return out
}

func TestStreamedToolConversationPerFormat(t *testing.T) {
	for _, f := range formats {
		t.Run(string(f.api), func(t *testing.T) {
			h := newHarness(t)
			key := h.key(alice)
			resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, true))
			if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
				t.Fatalf("first turn: %d %s", resp.StatusCode, body)
			}
			if !strings.Contains(string(body), `"ls"`) {
				t.Fatalf("no tool call in stream:\n%s", body)
			}
			h.clock.Advance(time.Second)
			resp, body = h.do(h.inference, "POST", f.path, key, f.followUp(f.model))
			if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `saw `) || strings.Contains(string(body), `"ls"`) {
				t.Fatalf("follow-up: %d %s", resp.StatusCode, body)
			}
			reqs := h.requests(alice)
			if len(reqs) != 2 {
				t.Fatalf("recorded %d requests", len(reqs))
			}
			for _, r := range reqs {
				if r.Status != 200 || r.TokensIn+r.CacheRead+r.CacheWrite <= 0 || r.TokensOut != 7 || r.CostUSD <= 0 || r.Model != f.model || r.Provider != "stub" {
					t.Fatalf("bad record %+v", r)
				}
			}
		})
	}
}

func TestNonStreamingIsMetered(t *testing.T) {
	for _, f := range formats {
		t.Run(string(f.api), func(t *testing.T) {
			h := newHarness(t)
			resp, body := h.do(h.inference, "POST", f.path, h.key(alice), f.first(f.model, false))
			if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"usage"`) {
				t.Fatalf("%d %s", resp.StatusCode, body)
			}
			reqs := h.requests(alice)
			if len(reqs) != 1 || reqs[0].TokensOut != 7 || reqs[0].CostUSD <= 0 {
				t.Fatalf("records %+v", reqs)
			}
		})
	}
}

func TestRepeatedPrefixReportsCacheRead(t *testing.T) {
	for _, f := range formats {
		t.Run(string(f.api), func(t *testing.T) {
			h := newHarness(t)
			key := h.key(alice)
			for range 2 {
				if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, true)); resp.StatusCode != 200 {
					t.Fatalf("%d %s", resp.StatusCode, body)
				}
				h.clock.Advance(time.Second)
			}
			reqs := h.requests(alice)
			if reqs[1].CacheRead != 0 || reqs[0].CacheRead <= 0 {
				t.Fatalf("cache read first=%d second=%d", reqs[1].CacheRead, reqs[0].CacheRead)
			}
			if f.api == gateway.Messages && reqs[1].CacheWrite <= 0 {
				t.Fatalf("anthropic cache write not metered: %+v", reqs[1])
			}
			want := (float64(reqs[0].TokensIn)*price.Input + float64(reqs[0].TokensOut)*price.Output + float64(reqs[0].CacheRead)*price.CacheRead + float64(reqs[0].CacheWrite)*price.CacheWrite) / 1e6
			if diff := reqs[0].CostUSD - want; diff > 1e-12 || diff < -1e-12 {
				t.Fatalf("cost %v, want %v", reqs[0].CostUSD, want)
			}
		})
	}
}

func TestInjectedUsageChunkIsHidden(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	f := formats[0]
	_, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, true))
	for _, d := range sseData(t, body) {
		if strings.Contains(d, `"usage"`) {
			t.Fatalf("client saw the injected usage chunk: %s", d)
		}
	}
	if !strings.Contains(string(body), "data: [DONE]") {
		t.Fatal("stream lost its terminator")
	}
	sent := h.stub.Requests()[0].Body["stream_options"]
	if string(sent) != `{"include_usage":true}` {
		t.Fatalf("upstream stream_options %s", sent)
	}
	req := f.first(f.model, true)
	req["stream_options"] = map[string]any{"include_usage": true}
	h.clock.Advance(time.Second)
	_, body = h.do(h.inference, "POST", f.path, key, req)
	if !strings.Contains(string(body), `"usage"`) {
		t.Fatal("client asked for usage and did not get it")
	}
	if reqs := h.requests(alice); reqs[0].TokensOut != 7 || reqs[1].TokensOut != 7 {
		t.Fatalf("records %+v", reqs)
	}
}

func TestRefusals(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	user := []any{map[string]any{"role": "user", "content": "hi"}}
	cases := []struct {
		name   string
		path   string
		body   any
		status int
		code   string
	}{
		{"hosted tool completions", "/v1/chat/completions", map[string]any{"model": "stub-completions", "messages": user, "tools": []any{map[string]any{"type": "web_search"}}}, 400, "provider_tool_refused"},
		{"hosted tool responses", "/v1/responses", map[string]any{"model": "stub-responses", "input": "hi", "tools": []any{map[string]any{"type": "web_search_preview"}}}, 400, "provider_tool_refused"},
		{"code interpreter", "/v1/responses", map[string]any{"model": "stub-responses", "input": "hi", "tools": []any{map[string]any{"type": "function", "name": "f"}, map[string]any{"type": "code_interpreter"}}}, 400, "provider_tool_refused"},
		{"remote mcp responses", "/v1/responses", map[string]any{"model": "stub-responses", "input": "hi", "tools": []any{map[string]any{"type": "mcp", "server_url": "https://x"}}}, 400, "provider_tool_refused"},
		{"hosted tool messages", "/v1/messages", map[string]any{"model": "stub-messages", "messages": user, "tools": []any{map[string]any{"type": "web_search_20250305", "name": "web_search"}}}, 400, "provider_tool_refused"},
		{"web fetch messages", "/v1/messages", map[string]any{"model": "stub-messages", "messages": user, "tools": []any{map[string]any{"type": "web_fetch_20250910", "name": "web_fetch"}}}, 400, "provider_tool_refused"},
		{"mcp_servers", "/v1/messages", map[string]any{"model": "stub-messages", "messages": user, "mcp_servers": []any{map[string]any{"type": "url", "url": "https://x"}}}, 400, "refused_field"},
		{"web_search_options", "/v1/chat/completions", map[string]any{"model": "stub-completions", "messages": user, "web_search_options": map[string]any{}}, 400, "refused_field"},
		{"previous_response_id", "/v1/responses", map[string]any{"model": "stub-responses", "input": "hi", "previous_response_id": "resp_x"}, 400, "refused_field"},
		{"conversation", "/v1/responses", map[string]any{"model": "stub-responses", "input": "hi", "conversation": "conv_x"}, 400, "refused_field"},
		{"remote image completions", "/v1/chat/completions", map[string]any{"model": "stub-completions", "messages": []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "image_url", "image_url": map[string]any{"url": "https://evil.test/x.png"}}}}}}, 400, "provider_fetch_refused"},
		{"remote image messages", "/v1/messages", map[string]any{"model": "stub-messages", "messages": []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "image", "source": map[string]any{"type": "url", "url": "HTTPS://evil.test/x.png"}}}}}}, 400, "provider_fetch_refused"},
		{"remote file responses", "/v1/responses", map[string]any{"model": "stub-responses", "input": []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "input_file", "file_url": "https://evil.test/a.pdf"}}}}}, 400, "provider_fetch_refused"},
		{"file id", "/v1/responses", map[string]any{"model": "stub-responses", "input": []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "input_file", "file_id": "file-x"}}}}}, 400, "provider_fetch_refused"},
		{"unentitled model", "/v1/chat/completions", map[string]any{"model": "stub-unpriced", "messages": user}, 403, "model_not_entitled"},
		{"unknown model", "/v1/chat/completions", map[string]any{"model": "gpt-9", "messages": user}, 404, "model_not_found"},
		{"wrong path", "/v1/chat/completions", map[string]any{"model": "stub-messages", "messages": user}, 400, "wrong_format"},
		{"provider without key", "/v1/chat/completions", map[string]any{"model": "nokey-chat", "messages": user}, 503, "provider_unavailable"},
		{"not json", "/v1/chat/completions", "[1]", 400, "invalid_request"},
		{"duplicate field", "/v1/chat/completions", `{"model":"stub-completions","model":"acme-chat","messages":[]}`, 400, "invalid_request"},
		{"no model", "/v1/chat/completions", map[string]any{"messages": user}, 400, "invalid_request"},
	}
	for _, c := range cases {
		resp, body := h.do(h.inference, "POST", c.path, key, c.body)
		if resp.StatusCode != c.status || resp.Header.Get("X-Loftbox-Gateway-Error") != c.code {
			t.Errorf("%s: %d %s, want %d %s", c.name, resp.StatusCode, body, c.status, c.code)
		}
	}
	if n := len(h.stub.Requests()); n != 0 {
		t.Fatalf("%d refused requests reached the provider", n)
	}
	anth, body := h.do(h.inference, "POST", "/v1/messages", key, cases[6].body)
	var shape struct {
		Type  string `json:"type"`
		Error struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &shape) != nil || shape.Type != "error" || shape.Error.Type != "refused_field" || anth.StatusCode != 400 {
		t.Fatalf("anthropic error shape: %s", body)
	}
	if reqs := h.requests(alice); len(reqs) != 0 {
		t.Fatalf("refusals were billed: %+v", reqs)
	}
}

func TestDataURLImagesPass(t *testing.T) {
	h := newHarness(t)
	body := map[string]any{"model": "stub-completions", "messages": []any{map[string]any{"role": "user", "content": []any{
		map[string]any{"type": "text", "text": "see https://example.com"},
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64,AAAA"}},
	}}}}
	if resp, data := h.do(h.inference, "POST", "/v1/chat/completions", h.key(alice), body); resp.StatusCode != 200 {
		t.Fatalf("%d %s", resp.StatusCode, data)
	}
}

func TestAuthentication(t *testing.T) {
	h := newHarness(t)
	body := formats[0].first("stub-completions", false)
	if resp, _ := h.do(h.inference, "POST", "/v1/chat/completions", "", body); resp.StatusCode != 401 {
		t.Fatalf("no key: %d", resp.StatusCode)
	}
	if resp, _ := h.do(h.inference, "POST", "/v1/chat/completions", "lgw-made-up", body); resp.StatusCode != 401 {
		t.Fatalf("bad key: %d", resp.StatusCode)
	}
	key := h.key(alice)
	if resp, _ := h.do(h.inference, "POST", "/v1/messages", "", formats[2].first("stub-messages", false), "X-Api-Key", key); resp.StatusCode != 200 {
		t.Fatalf("x-api-key: %d", resp.StatusCode)
	}
	if resp, body := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{"disabled": true}); resp.StatusCode != 200 {
		t.Fatalf("disable: %d %s", resp.StatusCode, body)
	}
	if resp, _ := h.do(h.inference, "POST", "/v1/chat/completions", key, body); resp.StatusCode != 403 {
		t.Fatalf("disabled key: %d", resp.StatusCode)
	}
	rotated := h.key(alice)
	if resp, _ := h.do(h.inference, "GET", "/v1/models", key, nil); resp.StatusCode != 401 {
		t.Fatalf("old key after rotation: %d", resp.StatusCode)
	}
	if resp, _ := h.do(h.inference, "GET", "/v1/models", rotated, nil); resp.StatusCode != 403 {
		t.Fatalf("rotation re-enabled a disabled key: %d", resp.StatusCode)
	}
}

func TestUpstreamHeadersAreReplaced(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	body := map[string]any{"model": "acme-chat", "service_tier": "priority", "store": true, "messages": []any{map[string]any{"role": "user", "content": "hi"}}}
	resp, data := h.do(h.inference, "POST", "/v1/chat/completions", key, body, "X-Forwarded-For", "10.0.0.1", "Cookie", "a=b", "OpenAI-Organization", "org-x")
	if resp.StatusCode != 200 {
		t.Fatalf("%d %s", resp.StatusCode, data)
	}
	seen := h.stub.Requests()[0]
	if got := seen.Header.Get("Authorization"); got != "Bearer sk-upstream-acme" {
		t.Fatalf("upstream auth %q", got)
	}
	for _, hdr := range []string{"X-Forwarded-For", "Cookie", "Openai-Organization", "X-Api-Key"} {
		if seen.Header.Get(hdr) != "" {
			t.Errorf("forwarded %s", hdr)
		}
	}
	if _, ok := seen.Body["service_tier"]; ok {
		t.Error("service_tier forwarded")
	}
	if _, ok := seen.Body["store"]; ok {
		t.Error("store forwarded on chat completions")
	}
	resp, data = h.do(h.inference, "POST", "/v1/messages", key, map[string]any{"model": "acme-claude", "max_tokens": 10, "messages": []any{map[string]any{"role": "user", "content": "hi"}}}, "Anthropic-Beta", "prompt-caching-2024-07-31")
	if resp.StatusCode != 200 {
		t.Fatalf("%d %s", resp.StatusCode, data)
	}
	seen = h.stub.Requests()[1]
	if seen.Header.Get("X-Api-Key") != "sk-upstream-acme" || seen.Header.Get("Authorization") != "" || seen.Header.Get("Anthropic-Version") == "" || seen.Header.Get("Anthropic-Beta") != "prompt-caching-2024-07-31" {
		t.Fatalf("anthropic upstream headers %v", seen.Header)
	}
	resp, data = h.do(h.inference, "POST", "/v1/responses", key, map[string]any{"model": "stub-responses", "store": true, "input": "hi"})
	if resp.StatusCode != 200 || string(h.stub.Requests()[2].Body["store"]) != "false" {
		t.Fatalf("store not forced false: %d %s %s", resp.StatusCode, data, h.stub.Requests()[2].Body["store"])
	}
}

func TestBudget(t *testing.T) {
	h := newHarness(t, func(c *gateway.Config) { c.Defaults.BudgetUSD = 0.0001 })
	key := h.key(alice)
	f := formats[0]
	if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != 200 {
		t.Fatalf("first: %d %s", resp.StatusCode, body)
	}
	for range 200 {
		resp, _ := h.do(h.inference, "POST", f.path, key, f.first(f.model, false))
		if resp.StatusCode == http.StatusTooManyRequests {
			break
		}
	}
	resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false))
	if resp.StatusCode != http.StatusTooManyRequests || resp.Header.Get("X-Loftbox-Gateway-Error") != "loftbox_budget" || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("over budget openai: %d hdr=%v %s", resp.StatusCode, resp.Header, body)
	}
	var oai struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &oai) != nil || oai.Error.Code != "loftbox_budget" {
		t.Fatalf("openai 429 body %s", body)
	}
	anth, abody := h.do(h.inference, "POST", "/v1/messages", key, formats[2].first("stub-messages", false))
	var ae struct {
		Type  string `json:"type"`
		Error struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	if anth.StatusCode != http.StatusTooManyRequests || anth.Header.Get("Retry-After") == "" || json.Unmarshal(abody, &ae) != nil || ae.Type != "error" || ae.Error.Type != "loftbox_budget" {
		t.Fatalf("anthropic 429: %d %v %s", anth.StatusCode, anth.Header, abody)
	}
	other := h.key(bob)
	if resp, _ := h.do(h.inference, "POST", f.path, other, f.first(f.model, false)); resp.StatusCode != 200 {
		t.Fatalf("one tenant's budget blocked another: %d", resp.StatusCode)
	}
	h.clock.Advance(3 * 24 * time.Hour)
	if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != 200 {
		t.Fatalf("after monthly reset: %d %s", resp.StatusCode, body)
	}
	resp, body = h.do(h.control, "GET", "/control/keys/"+string(alice), h.admin, nil)
	var k gateway.Key
	if err := json.Unmarshal(body, &k); err != nil || resp.StatusCode != 200 {
		t.Fatal(err)
	}
	if k.SpentUSD <= 0 || k.SpentUSD > 0.0001 || !k.PeriodStart.Equal(time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("after reset key %+v", k)
	}
}

func TestBudgetNeverHasNoRetryAfter(t *testing.T) {
	h := newHarness(t, func(c *gateway.Config) {
		c.Defaults.BudgetUSD = 0.00001
		c.Defaults.BudgetReset = gateway.Never
	})
	key := h.key(alice)
	f := formats[0]
	for range 100 {
		resp, _ := h.do(h.inference, "POST", f.path, key, f.first(f.model, false))
		if resp.StatusCode == http.StatusTooManyRequests {
			if resp.Header.Get("Retry-After") != "" {
				t.Fatalf("never-resetting budget set Retry-After=%q", resp.Header.Get("Retry-After"))
			}
			return
		}
	}
	t.Fatal("budget never exhausted")
}

func TestHourlySpendLimit(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	resp, body := h.do(h.control, "GET", "/control/keys/"+string(alice), h.admin, nil)
	var k gateway.Key
	if json.Unmarshal(body, &k) != nil || resp.StatusCode != 200 || k.HourlyLimitUSD != 0 {
		t.Fatalf("default hourly limit: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{"hourlyLimitUsd": 0.00005}); resp.StatusCode != 200 {
		t.Fatalf("patch hourly limit: %d %s", resp.StatusCode, body)
	}
	f := formats[0]
	hit := false
	for range 50 {
		r, _ := h.do(h.inference, "POST", f.path, key, f.first(f.model, false))
		if r.StatusCode == http.StatusTooManyRequests {
			if r.Header.Get("X-Loftbox-Gateway-Error") != "loftbox_budget" || r.Header.Get("Retry-After") == "" {
				t.Fatalf("hourly 429 headers=%v", r.Header)
			}
			hit = true
			break
		}
		h.clock.Advance(time.Second)
	}
	if !hit {
		t.Fatal("hourly spend limit never triggered")
	}
	h.clock.Advance(time.Hour + time.Second)
	if r, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); r.StatusCode != 200 {
		t.Fatalf("after hourly window expired: %d %s", r.StatusCode, body)
	}
}

func TestRateLimit(t *testing.T) {
	h := newHarness(t, func(c *gateway.Config) { c.Defaults.RPM = 2 })
	key := h.key(alice)
	f := formats[0]
	for i := range 2 {
		if resp, _ := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != 200 {
			t.Fatalf("request %d: %d", i, resp.StatusCode)
		}
	}
	resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false))
	if resp.StatusCode != 429 || resp.Header.Get("X-Loftbox-Gateway-Error") != "loftbox_budget" || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("third: %d %v %s", resp.StatusCode, resp.Header, body)
	}
	h.clock.Advance(30 * time.Second)
	if resp, _ := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != 200 {
		t.Fatalf("after refill: %d", resp.StatusCode)
	}
}

func TestHostedToolsGovernanceAndMetering(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	if resp, _ := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{"allowedHostedTools": []string{"web_search"}}); resp.StatusCode != 400 {
		t.Fatalf("allowed unpriced hosted tool: %d", resp.StatusCode)
	}
	for tool, usd := range map[string]float64{
		"web_search": 0.02, "web_fetch": 0.01, "code_execution": 0.05, "file_search": 0.03, "remote_mcp": 0.04,
	} {
		if resp, body := h.do(h.control, "PUT", "/control/hosted-tools/"+tool, h.admin, map[string]any{"priceUsd": usd}); resp.StatusCode != 200 {
			t.Fatalf("put tool price %s: %d %s", tool, resp.StatusCode, body)
		}
	}
	if resp, body := h.do(h.control, "GET", "/control/hosted-tools", h.admin, nil); resp.StatusCode != 200 || !strings.Contains(string(body), `"web_search":0.02`) {
		t.Fatalf("get hosted tools: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{
		"allowedHostedTools": []string{"web_search", "remote_mcp", "code_execution"},
	}); resp.StatusCode != 200 {
		t.Fatalf("patch hosted tools: %d %s", resp.StatusCode, body)
	}
	user := []any{map[string]any{"role": "user", "content": "hi"}}
	anthReq := map[string]any{
		"model": "stub-messages", "stream": true, "messages": user,
		"tools":       []any{map[string]any{"type": "web_search_20250305", "name": "web_search"}},
		"mcp_servers": []any{map[string]any{"type": "url", "url": "https://mcp.example.com/sse", "name": "stub"}},
	}
	if resp, body := h.do(h.inference, "POST", "/v1/messages", key, anthReq); resp.StatusCode != 200 {
		t.Fatalf("anthropic hosted tools: %d %s", resp.StatusCode, body)
	}
	h.clock.Advance(time.Millisecond)
	respReq := map[string]any{
		"model": "stub-responses", "stream": false, "input": "hi",
		"tools": []any{
			map[string]any{"type": "web_search_preview"},
			map[string]any{"type": "code_interpreter"},
			map[string]any{"type": "mcp", "server_url": "https://mcp.example.com"},
		},
	}
	if resp, body := h.do(h.inference, "POST", "/v1/responses", key, respReq); resp.StatusCode != 200 {
		t.Fatalf("responses hosted tools: %d %s", resp.StatusCode, body)
	}
	h.clock.Advance(time.Millisecond)
	compReq := map[string]any{
		"model": "stub-completions", "stream": false, "messages": user,
		"web_search_options": map[string]any{},
	}
	if resp, body := h.do(h.inference, "POST", "/v1/chat/completions", key, compReq); resp.StatusCode != 200 {
		t.Fatalf("completions web_search_options: %d %s", resp.StatusCode, body)
	}
	reqs := h.requests(alice)
	if len(reqs) != 3 {
		t.Fatalf("got %d requests", len(reqs))
	}
	if reqs[2].CostUSD < 0.06 {
		t.Fatalf("anthropic hosted cost too low: %+v", reqs[2])
	}
	if reqs[1].CostUSD < 0.11 {
		t.Fatalf("responses hosted cost too low: %+v", reqs[1])
	}
	if reqs[0].CostUSD < 0.02 {
		t.Fatalf("completions hosted cost too low: %+v", reqs[0])
	}
	if resp, body := h.do(h.inference, "POST", "/v1/messages", key, map[string]any{
		"model": "stub-messages", "messages": user,
		"tools": []any{map[string]any{"type": "web_fetch_20250910", "name": "web_fetch"}},
	}); resp.StatusCode != 400 || resp.Header.Get("X-Loftbox-Gateway-Error") != "provider_tool_refused" {
		t.Fatalf("disallowed web_fetch: %d %s", resp.StatusCode, body)
	}
	if resp, _ := h.do(h.control, "DELETE", "/control/hosted-tools/web_search", h.admin, nil); resp.StatusCode != 204 {
		t.Fatalf("delete tool price: %d", resp.StatusCode)
	}
	if resp, _ := h.do(h.inference, "POST", "/v1/chat/completions", key, compReq); resp.StatusCode != 400 {
		t.Fatalf("unpriced tool still allowed: %d", resp.StatusCode)
	}
	if resp, body := h.do(h.inference, "POST", "/v1/responses", key, map[string]any{
		"model": "stub-responses", "stream": true, "input": "hi",
		"tools": []any{map[string]any{"type": "mcp", "server_url": "https://mcp.example.com"}},
	}); resp.StatusCode != 200 || !strings.Contains(string(body), `"mcp_call"`) {
		t.Fatalf("responses streamed mcp: %d %s", resp.StatusCode, body)
	}
}

func TestNullRefusedFieldsAreTolerated(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	if resp, body := h.do(h.inference, "POST", "/v1/responses", key, map[string]any{
		"model": "stub-responses", "input": "hi", "previous_response_id": nil, "background": false,
	}); resp.StatusCode != 200 {
		t.Fatalf("null/false responses fields refused: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.inference, "POST", "/v1/messages", key, map[string]any{
		"model": "stub-messages", "messages": []any{map[string]any{"role": "user", "content": "hi"}}, "mcp_servers": []any{},
	}); resp.StatusCode != 200 {
		t.Fatalf("empty mcp_servers refused: %d %s", resp.StatusCode, body)
	}
}

func TestEgressAgentRuleValidation(t *testing.T) {
	h := newHarness(t)
	if resp, body := h.do(h.control, "PUT", "/control/egress", h.admin, map[string]any{
		"mode": "denylist", "rules": []any{map[string]any{"host": "example.com", "action": "allow", "agent": "loft"}},
	}); resp.StatusCode != 200 {
		t.Fatalf("valid agent rule: %d %s", resp.StatusCode, body)
	}
	if resp, _ := h.do(h.control, "PUT", "/control/egress", h.admin, map[string]any{
		"mode": "denylist", "rules": []any{map[string]any{"host": "example.com", "action": "allow", "agent": "BAD_AGENT"}},
	}); resp.StatusCode != 400 {
		t.Fatalf("invalid agent name accepted: %d", resp.StatusCode)
	}
}

func TestOpenStoreMigratesLegacyKeysTable(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(t.Context(), `
		CREATE TABLE keys (
			tenant TEXT PRIMARY KEY,
			hash TEXT NOT NULL UNIQUE,
			allowed_models TEXT NOT NULL,
			budget_usd REAL NOT NULL,
			spent_usd REAL NOT NULL DEFAULT 0,
			period_start INTEGER NOT NULL,
			rpm INTEGER NOT NULL,
			disabled INTEGER NOT NULL DEFAULT 0,
			created INTEGER NOT NULL
		);
		INSERT INTO keys (tenant, hash, allowed_models, budget_usd, period_start, rpm, created)
		VALUES ('`+string(alice)+`', 'h1', '["m1"]', 10, 0, 60, 0);
	`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	s, err := gateway.OpenStore(t.Context(), dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	k, err := s.Key(t.Context(), alice)
	if err != nil || len(k.AllowedHostedTools) != 0 || k.HourlyLimitUSD != 0 {
		t.Fatalf("migrated key: %+v %v", k, err)
	}
}

func TestControlAuthorization(t *testing.T) {
	h := newHarness(t)
	for _, tok := range []string{"", "nope", h.egress} {
		if resp, _ := h.do(h.control, "POST", "/control/keys/"+string(alice), tok, nil); resp.StatusCode != 401 {
			t.Errorf("token %q issued a key: %d", tok, resp.StatusCode)
		}
	}
	if resp, _ := h.do(h.control, "PUT", "/control/egress", h.egress, map[string]any{"mode": "allowlist", "rules": []any{}}); resp.StatusCode != 401 {
		t.Fatalf("egress token wrote policy: %d", resp.StatusCode)
	}
	resp, body := h.do(h.control, "GET", "/control/egress", h.egress, nil)
	if resp.StatusCode != 200 || !strings.Contains(string(body), `"providerHosts":[]`) {
		t.Fatalf("egress read: %d %s", resp.StatusCode, body)
	}
	if resp, _ := h.do(h.control, "POST", "/control/keys/not-a-tenant", h.admin, nil); resp.StatusCode != 400 {
		t.Fatalf("bad tenant id: %d", resp.StatusCode)
	}
	if resp, _ := h.do(h.control, "PUT", "/control/egress", h.admin, map[string]any{"mode": "allowlist", "rules": []any{map[string]any{"host": "*.github.com", "action": "allow"}}}); resp.StatusCode != 200 {
		t.Fatalf("admin wrote policy: %d", resp.StatusCode)
	}
	if resp, _ := h.do(h.control, "PUT", "/control/egress", h.admin, map[string]any{"mode": "allowlist", "rules": []any{map[string]any{"host": "*", "action": "allow"}}}); resp.StatusCode != 400 {
		t.Fatalf("bare wildcard accepted: %d", resp.StatusCode)
	}
}

func TestPriceOverrideCannotMoveAProviderKey(t *testing.T) {
	h := newHarness(t)
	priced := func(baseURL string) map[string]any {
		return map[string]any{
			"provider": "acme", "api": "anthropic-messages", "baseUrl": baseURL,
			"cost":          map[string]any{"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0},
			"contextWindow": 10, "maxTokens": 5,
		}
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/acme-claude", h.admin, priced("https://attacker.test")); resp.StatusCode != 400 {
		t.Fatalf("a price override moved the provider key: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/acme-claude", h.admin, priced(h.upstream)); resp.StatusCode != 200 {
		t.Fatalf("price override on the operator's base URL: %d %s", resp.StatusCode, body)
	}
}

func TestModelLabelReachesTheModelsFile(t *testing.T) {
	h := newHarness(t)
	h.key(alice)
	priced := func(extra map[string]any) map[string]any {
		body := map[string]any{
			"provider": "stub", "api": "openai-completions", "baseUrl": h.upstream + "/v1",
			"cost":          map[string]any{"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0},
			"contextWindow": 10, "maxTokens": 5,
		}
		for k, v := range extra {
			body[k] = v
		}
		return body
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, priced(map[string]any{"name": "  Loft Fast  ", "description": "  Everyday work  "})); resp.StatusCode != 200 {
		t.Fatalf("label a served model: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-responses", h.admin, priced(map[string]any{"name": strings.Repeat("long", 40)})); resp.StatusCode != 400 {
		t.Fatalf("overlong name accepted: %d %s", resp.StatusCode, body)
	}
	resp, body := h.do(h.control, "GET", "/control/keys/"+string(alice)+"/models", h.admin, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("%d %s", resp.StatusCode, body)
	}
	var models []struct {
		ID, Name, Description string
	}
	if err := json.Unmarshal(body, &models); err != nil {
		t.Fatal(err)
	}
	find := func(id string) (string, string) {
		i := slices.IndexFunc(models, func(m struct{ ID, Name, Description string }) bool { return m.ID == id })
		if i < 0 {
			t.Fatalf("%s is not in models.json: %s", id, body)
		}
		return models[i].Name, models[i].Description
	}
	if name, description := find("stub-completions"); name != "Loft Fast" || description != "Everyday work" {
		t.Fatalf("stub-completions is %q / %q in models.json", name, description)
	}
	if name, description := find("stub-messages"); name != "stub-messages" || description != "" {
		t.Fatalf("an unlabelled model is %q / %q in models.json", name, description)
	}
}

func TestModelsFileCarriesCapabilitiesThroughAPriceOverride(t *testing.T) {
	h := newHarness(t)
	h.key(alice)
	override := map[string]any{
		"provider": "stub", "api": "openai-completions", "baseUrl": "http://127.0.0.1:1/v1",
		"cost": map[string]any{"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0}, "contextWindow": 10, "maxTokens": 5, "name": "Loft Fast",
	}
	capabilities := func() string {
		_, body := h.do(h.control, "GET", "/control/keys/"+string(alice)+"/models", h.admin, nil)
		var models []struct {
			ID           string
			Capabilities json.RawMessage
		}
		if err := json.Unmarshal(body, &models); err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(models, func(m struct {
			ID           string
			Capabilities json.RawMessage
		}) bool {
			return m.ID == "stub-completions"
		})
		if i < 0 {
			t.Fatalf("stub-completions is not in models.json: %s", body)
		}
		return string(models[i].Capabilities)
	}
	want := `{"reasoning":false,"input":["text"]}`
	if got := capabilities(); got != want {
		t.Fatalf("configured capabilities %s, want %s", got, want)
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, override); resp.StatusCode != 200 {
		t.Fatalf("override: %d %s", resp.StatusCode, body)
	}
	if got := capabilities(); got != want {
		t.Fatalf("overridden capabilities %s, want %s", got, want)
	}
	override["capabilities"] = map[string]any{"input": []string{"audio"}}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, override); resp.StatusCode != 400 {
		t.Fatalf("an unknown input was accepted: %d %s", resp.StatusCode, body)
	}
}

func TestTenantModelsFile(t *testing.T) {
	h := newHarness(t)
	h.key(alice)
	resp, body := h.do(h.control, "GET", "/control/keys/"+string(alice)+"/models", h.admin, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("%d %s", resp.StatusCode, body)
	}
	var models []struct {
		ID, API, BaseURL string
		MaxTokens        int64
	}
	if err := json.Unmarshal(body, &models); err != nil {
		t.Fatal(err)
	}
	if len(models) != 6 || models[0].ID != "stub-messages" || models[0].BaseURL != "http://gateway.internal" || models[1].BaseURL != "http://gateway.internal/v1" || models[0].MaxTokens != 100 {
		t.Fatalf("models.json %s", body)
	}
	for _, m := range models {
		if m.ID == "stub-unpriced" {
			t.Fatal("unpriced model entitled")
		}
	}
	if resp, body := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{"allowedModels": []string{"stub-unpriced"}}); resp.StatusCode != 400 {
		t.Fatalf("entitled an unpriced model: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-unpriced", h.admin, map[string]any{"provider": "stub", "api": "openai-completions", "baseUrl": "http://127.0.0.1:1/v1", "cost": map[string]any{"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0}, "contextWindow": 10, "maxTokens": 5}); resp.StatusCode != 200 {
		t.Fatalf("price override: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PATCH", "/control/keys/"+string(alice), h.admin, map[string]any{"allowedModels": []string{"stub-unpriced"}}); resp.StatusCode != 200 {
		t.Fatalf("entitle after pricing: %d %s", resp.StatusCode, body)
	}
}

func TestModelsList(t *testing.T) {
	h := newHarness(t)
	resp, body := h.do(h.inference, "GET", "/v1/models", h.key(alice), nil)
	if resp.StatusCode != 200 || !strings.Contains(string(body), `"id":"stub-messages"`) || strings.Contains(string(body), "stub-unpriced") {
		t.Fatalf("%d %s", resp.StatusCode, body)
	}
}

func TestMetrics(t *testing.T) {
	h := newHarness(t)
	f := formats[0]
	h.do(h.inference, "POST", f.path, h.key(alice), f.first(f.model, false))
	_, body := h.do(h.control, "GET", "/metrics", "", nil)
	for _, want := range []string{
		`loftbox_gateway_requests_total{model="stub-completions",status="200"} 1`,
		fmt.Sprintf(`loftbox_gateway_budget_usd{tenant=%q} 10`, alice),
		`loftbox_gateway_tokens_total{model="stub-completions",kind="output"} 7`,
	} {
		if !strings.Contains(string(body), want) {
			t.Errorf("metrics missing %s\n%s", want, body)
		}
	}
}
