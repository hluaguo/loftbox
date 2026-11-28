package gateway_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestStreamOptionsVariantsAreServed(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	for _, opts := range []string{"null", `true`, `[]`, `"x"`, `{}`, `{"include_usage":false}`} {
		body := `{"model":"stub-completions","stream":true,"stream_options":` + opts + `,"messages":[{"role":"user","content":"hi"}]}`
		resp, data := h.do(h.inference, "POST", "/v1/chat/completions", key, body)
		if resp.StatusCode != http.StatusOK || !strings.Contains(string(data), "data: [DONE]") {
			t.Fatalf("stream_options %s: %d %s", opts, resp.StatusCode, data)
		}
	}
	sent := h.stub.Requests()[0].Body["stream_options"]
	if !strings.Contains(string(sent), `"include_usage":true`) {
		t.Fatalf("stream_options were not injected: %s", sent)
	}
	if reqs := h.requests(alice); len(reqs) != 6 || reqs[0].TokensOut != 7 || reqs[0].CostUSD <= 0 {
		t.Fatalf("metered %+v", reqs)
	}
}
