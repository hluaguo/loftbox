package gateway_test

import (
	"net/http"
	"testing"
	"time"
)

func TestRequestLogKeepsOnlyTheRetentionWindow(t *testing.T) {
	h := newHarness(t)
	body := map[string]any{"model": "stub-completions", "messages": []any{map[string]any{"role": "user", "content": "hello"}}}
	first := h.key(alice)
	if resp, data := h.do(h.inference, "POST", "/v1/chat/completions", first, body); resp.StatusCode != http.StatusOK {
		t.Fatalf("first request: %d %s", resp.StatusCode, data)
	}
	h.clock.Advance(40 * 24 * time.Hour)
	if resp, data := h.do(h.inference, "POST", "/v1/chat/completions", first, body); resp.StatusCode != http.StatusOK {
		t.Fatalf("second request: %d %s", resp.StatusCode, data)
	}
	logged := h.requests(alice)
	if len(logged) != 1 {
		t.Fatalf("request log holds %d rows for one tenant after 40 days at a 30 day retention: %+v", len(logged), logged)
	}
	if logged[0].TS.Before(h.clock.Now().Add(-30 * 24 * time.Hour)) {
		t.Fatalf("kept a row from %s, past the 30 day retention", logged[0].TS)
	}
}
