package stub

import (
	"encoding/json"
	"net/http"
	"sync"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

func NewDeepSeekSmoke(key secret.Value) http.Handler {
	turns := []turn{
		{tool: "smoke_result", toolID: "call_smoke_result", toolArgs: "{}"},
		{text: "LOFTBOX_SMOKE_OK", usage: usage{cached: 16}},
		{tool: "fs", toolID: "call_fs", toolArgs: `{"action":"write","path":"smoke.txt","content":"LOFTBOX_SMOKE_SESSION_OK"}`},
		{text: "Created smoke.txt.", usage: usage{cached: 12}},
		{text: "LOFTBOX_SMOKE_SESSION_OK", usage: usage{cached: 20}},
	}
	var mu sync.Mutex
	next := 0
	mux := http.NewServeMux()
	mux.HandleFunc("POST /chat/completions", func(w http.ResponseWriter, r *http.Request) {
		token, ok := secret.FromRequest(r)
		if r.Header.Get("Authorization") == "" || !ok || !key.Equal(token) {
			httpx.Error(w, http.StatusUnauthorized, "expected the fixture upstream credential")
			return
		}
		var request struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Model != "deepseek-flash" || !request.Stream {
			httpx.Error(w, http.StatusBadRequest, "expected a DeepSeek Flash streaming request")
			return
		}
		mu.Lock()
		if next >= len(turns) {
			mu.Unlock()
			httpx.Error(w, http.StatusBadRequest, "unexpected extra smoke request")
			return
		}
		t := turns[next]
		next++
		mu.Unlock()
		t.model, t.stream = request.Model, true
		t.usage.prompt, t.usage.output = 50, 8
		completions{}.write(w, t)
	})
	return mux
}
