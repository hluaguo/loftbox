package gateway

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"time"
)

type API string

const (
	Completions API = "openai-completions"
	Responses   API = "openai-responses"
	Messages    API = "anthropic-messages"
)

var servedPaths = map[string]API{
	"/v1/chat/completions": Completions,
	"/v1/responses":        Responses,
	"/v1/messages":         Messages,
}

func (a API) Valid() bool {
	return a == Completions || a == Responses || a == Messages
}

func (a API) upstreamPath() string {
	switch a {
	case Completions:
		return "/chat/completions"
	case Responses:
		return "/responses"
	}
	return "/v1/messages"
}

func (a API) guestBaseURL(gateway string) string {
	if a == Messages {
		return gateway
	}
	return gateway + "/v1"
}

func (a API) setAuth(h http.Header, set func(h http.Header, name, prefix string)) {
	if a == Messages {
		set(h, "X-Api-Key", "")
		if h.Get("Anthropic-Version") == "" {
			h.Set("Anthropic-Version", "2023-06-01")
		}
		return
	}
	set(h, "Authorization", "Bearer ")
}

type openAIError struct {
	Error openAIErrorBody `json:"error"`
}

type openAIErrorBody struct {
	Message string `json:"message"`
	Type    string `json:"type"`
	Code    string `json:"code"`
}

type anthropicError struct {
	Type  string             `json:"type"`
	Error anthropicErrorBody `json:"error"`
}

type anthropicErrorBody struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

func (a API) writeError(w http.ResponseWriter, status int, code, msg string) {
	var body any = openAIError{Error: openAIErrorBody{Message: msg, Type: code, Code: code}}
	if a == Messages {
		body = anthropicError{Type: "error", Error: anthropicErrorBody{Type: code, Message: msg}}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Loftbox-Gateway-Error", code)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (a API) writeRefusal(w http.ResponseWriter, r *refusal) {
	if r.retryAfter > 0 {
		secs := max(1, int(math.Ceil(r.retryAfter.Seconds())))
		w.Header().Set("Retry-After", strconv.Itoa(secs))
	}
	a.writeError(w, r.status, r.code, r.msg)
}

type refusal struct {
	status     int
	code       string
	msg        string
	retryAfter time.Duration
}

func (r *refusal) Error() string { return fmt.Sprintf("%d %s: %s", r.status, r.code, r.msg) }

func refuse(status int, code, format string, args ...any) *refusal {
	return &refusal{status: status, code: code, msg: fmt.Sprintf(format, args...)}
}

func refuseRetry(status int, code string, after time.Duration, format string, args ...any) *refusal {
	return &refusal{status: status, code: code, msg: fmt.Sprintf(format, args...), retryAfter: after}
}
