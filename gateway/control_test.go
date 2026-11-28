package gateway_test

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"loftbox/gateway"
)

func TestRequestLogSince(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	f := formats[0]
	for range 2 {
		if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != http.StatusOK {
			t.Fatalf("inference: %d %s", resp.StatusCode, body)
		}
		h.clock.Advance(time.Hour)
	}
	all := h.requests(alice)
	if len(all) != 2 {
		t.Fatalf("recorded %d requests, want 2", len(all))
	}
	newest := all[0].TS
	since := h.clock.Now().Add(-90 * time.Minute).Unix()
	resp, body := h.do(h.control, "GET", "/control/requests?since="+strconv.FormatInt(since, 10), h.admin, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("requests since: %d %s", resp.StatusCode, body)
	}
	var kept []gateway.Request
	if err := json.Unmarshal(body, &kept); err != nil {
		t.Fatalf("decode: %v %s", err, body)
	}
	if len(kept) != 1 || !kept[0].TS.Equal(newest) {
		t.Fatalf("since kept %+v, want only the request at %s", kept, newest)
	}
	if resp, body := h.do(h.control, "GET", "/control/requests", h.admin, nil); resp.StatusCode != http.StatusOK || !strings.Contains(string(body), newest.Format(time.RFC3339Nano)) {
		t.Fatalf("requests without since: %d %s", resp.StatusCode, body)
	}
	for _, raw := range []string{"abc", "-1"} {
		resp, body := h.do(h.control, "GET", "/control/requests?since="+raw, h.admin, nil)
		if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "since must be unix seconds") {
			t.Fatalf("since=%s: %d %s", raw, resp.StatusCode, body)
		}
	}
}

func TestRequestLogSinceBeyondMilliseconds(t *testing.T) {
	h := newHarness(t)
	if resp, body := h.do(h.inference, "POST", "/v1/chat/completions", h.key(alice), map[string]any{"model": "stub-completions", "messages": []any{map[string]any{"role": "user", "content": "hi"}}}); resp.StatusCode != http.StatusOK {
		t.Fatalf("inference: %d %s", resp.StatusCode, body)
	}
	for _, raw := range []string{"9223372036854775807", "9223372036854776"} {
		resp, body := h.do(h.control, "GET", "/control/requests?since="+raw, h.admin, nil)
		if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "since must be unix seconds") {
			t.Fatalf("since=%s: %d %s", raw, resp.StatusCode, body)
		}
	}
	resp, body := h.do(h.control, "GET", "/control/requests?since=9223372036854775", h.admin, nil)
	var kept []gateway.Request
	if err := json.Unmarshal(body, &kept); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("since at the millisecond limit: %d %s %v", resp.StatusCode, body, err)
	}
	if len(kept) != 0 {
		t.Fatalf("a since after every row returned %d rows: %s", len(kept), body)
	}
}

func TestDefaultsRefuseAnUnpricedHostedTool(t *testing.T) {
	h := newHarness(t)
	_, before := h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	defaults := func(tools []string) map[string]any {
		return map[string]any{"models": []string{"stub-completions"}, "allowedHostedTools": tools, "budgetUsd": 10.0, "hourlyLimitUsd": 0.0, "budgetReset": "monthly", "rpm": 600}
	}
	resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"web_search"}))
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "requires a price") {
		t.Fatalf("an unpriced default hosted tool: %d %s", resp.StatusCode, body)
	}
	if _, after := h.do(h.control, "GET", "/control/defaults", h.admin, nil); string(after) != string(before) {
		t.Fatalf("a refused default changed the stored defaults:\nwas %s\nnow %s", before, after)
	}
	if resp, body := h.do(h.control, "PUT", "/control/hosted-tools/web_search", h.admin, map[string]any{"priceUsd": 0.02}); resp.StatusCode != http.StatusOK {
		t.Fatalf("price the tool: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"web_search"})); resp.StatusCode != http.StatusOK {
		t.Fatalf("a priced default hosted tool: %d %s", resp.StatusCode, body)
	}
	resp, body = h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"allowedHostedTools":["web_search"]`) {
		t.Fatalf("priced default hosted tool not stored: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"code_execution"})); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("an unpriced default after a priced one: %d %s", resp.StatusCode, body)
	}
}
