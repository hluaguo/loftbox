package stub

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"loftbox/internal/shared/secret"
)

func TestDeepSeekSmokeFixtureSequenceAndCredential(t *testing.T) {
	key := secret.New([]byte("fixture-upstream-key"))
	handler := NewDeepSeekSmoke(key)
	post := func(path string, token secret.Value) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"model":"deepseek-flash","stream":true}`))
		token.SetHeader(req.Header, "Authorization", "Bearer ")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	if rec := post("/chat/completions", secret.New([]byte("wrong-fixture-key"))); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unexpected credential status %d", rec.Code)
	}
	if rec := post("/v1/chat/completions", key); rec.Code != http.StatusNotFound {
		t.Fatalf("unexpected fixture path status %d", rec.Code)
	}
	for _, turn := range []struct {
		text, cache string
	}{
		{"call_smoke_result", "0"},
		{"LOFTBOX_SMOKE_OK", "16"},
		{"call_fs", "0"},
		{"Created", "12"},
		{"LOFTBOX_SMOKE_SESSION_OK", "20"},
	} {
		rec := post("/chat/completions", key)
		body := rec.Body.String()
		if rec.Code != http.StatusOK || !strings.Contains(body, turn.text) || !strings.Contains(body, `"cached_tokens":`+turn.cache) ||
			!strings.Contains(body, `"prompt_tokens":50`) || !strings.Contains(body, `"completion_tokens":8`) || !strings.Contains(body, "data: [DONE]") {
			t.Fatalf("fixture turn %s: %d %s", turn.text, rec.Code, body)
		}
	}
	if rec := post("/chat/completions", key); rec.Code != http.StatusBadRequest {
		t.Fatalf("fixture accepted an extra turn: %d", rec.Code)
	}
}
