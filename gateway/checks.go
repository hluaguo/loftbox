package gateway

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

var refusedFields = map[API][]string{
	Completions: {"web_search_options"},
	Responses:   {"previous_response_id", "conversation", "prompt", "background"},
	Messages:    {"mcp_servers", "container"},
}

var mediaURLKeys = map[string]bool{"url": true, "image_url": true, "file_url": true}

type prepared struct {
	body          []byte
	model         string
	stream        bool
	injectedUsage bool
}

func prepare(api API, raw []byte) (*prepared, *refusal) {
	obj, err := parseObject(raw)
	if err != nil {
		return nil, refuse(http.StatusBadRequest, "invalid_request", "%s", err)
	}
	model, ok := obj.string("model")
	if !ok || model == "" {
		return nil, refuse(http.StatusBadRequest, "invalid_request", "model is required")
	}
	for _, name := range refusedFields[api] {
		if obj.has(name) {
			return nil, refuse(http.StatusBadRequest, "refused_field", "%s is not allowed through the Loftbox gateway", name)
		}
	}
	if r := checkTools(api, obj); r != nil {
		return nil, r
	}
	if r := checkProviderFetches(raw); r != nil {
		return nil, r
	}
	obj.remove("service_tier")
	switch api {
	case Responses:
		obj.set("store", json.RawMessage("false"))
	case Completions:
		obj.remove("store")
	}
	p := &prepared{model: model, stream: obj.truthy("stream")}
	if api == Completions && p.stream {
		p.injectedUsage = ensureIncludeUsage(obj)
	}
	p.body = obj.bytes()
	return p, nil
}

func checkTools(api API, obj *object) *refusal {
	raw, ok := obj.get("tools")
	if !ok || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil
	}
	var tools []map[string]json.RawMessage
	if err := json.Unmarshal(raw, &tools); err != nil {
		return refuse(http.StatusBadRequest, "invalid_request", "tools must be an array of objects")
	}
	for i, tool := range tools {
		var kind string
		if t, ok := tool["type"]; ok {
			if err := json.Unmarshal(t, &kind); err != nil {
				return refuse(http.StatusBadRequest, "invalid_request", "tools[%d].type must be a string", i)
			}
		}
		if !plainFunction(api, kind) {
			return refuse(http.StatusBadRequest, "provider_tool_refused", "tools[%d] has type %q: only function tools run through the Loftbox gateway", i, kind)
		}
	}
	return nil
}

func plainFunction(api API, kind string) bool {
	if api == Messages {
		return kind == "" || kind == "custom"
	}
	return kind == "function"
}

func checkProviderFetches(raw []byte) *refusal {
	dec := json.NewDecoder(bytes.NewReader(raw))
	var stack []bool
	expectKey := false
	key := ""
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return refuse(http.StatusBadRequest, "invalid_request", "request body: %s", err)
		}
		if d, ok := tok.(json.Delim); ok {
			switch d {
			case '{':
				stack = append(stack, true)
				expectKey = true
			case '[':
				stack = append(stack, false)
				expectKey = false
			default:
				stack = stack[:len(stack)-1]
				expectKey = len(stack) > 0 && stack[len(stack)-1]
			}
			continue
		}
		if expectKey {
			key = tok.(string)
			expectKey = false
			continue
		}
		if s, ok := tok.(string); ok {
			if key == "file_id" && len(stack) > 0 && stack[len(stack)-1] {
				return refuse(http.StatusBadRequest, "provider_fetch_refused", "file_id references provider-stored files; send the content inline")
			}
			if mediaURLKeys[key] && isRemoteURL(s) {
				return refuse(http.StatusBadRequest, "provider_fetch_refused", "%s points at a remote URL the provider would fetch; send the content inline", key)
			}
		}
		expectKey = len(stack) > 0 && stack[len(stack)-1]
	}
}

func isRemoteURL(s string) bool {
	lower := strings.ToLower(strings.TrimSpace(s))
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "//")
}

func ensureIncludeUsage(obj *object) bool {
	opts := map[string]json.RawMessage{}
	if raw, ok := obj.get("stream_options"); ok {
		if json.Unmarshal(raw, &opts) != nil {
			opts = map[string]json.RawMessage{}
		}
	}
	if bytes.Equal(bytes.TrimSpace(opts["include_usage"]), []byte("true")) {
		return false
	}
	opts["include_usage"] = json.RawMessage("true")
	data, _ := json.Marshal(opts)
	obj.set("stream_options", data)
	return true
}
