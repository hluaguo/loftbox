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
