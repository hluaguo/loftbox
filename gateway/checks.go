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
	Responses: {"previous_response_id", "conversation", "prompt", "background"},
}

var mediaURLKeys = map[string]bool{"url": true, "image_url": true, "file_url": true}

type prepared struct {
	body             []byte
	model            string
	stream           bool
	injectedUsage    bool
	usedWebSearchOpt bool
}

func isBlankField(name string, raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if bytes.Equal(trimmed, []byte("null")) {
		return true
	}
	if name == "background" && bytes.Equal(trimmed, []byte("false")) {
		return true
	}
	if name == "mcp_servers" {
		var arr []json.RawMessage
		return json.Unmarshal(trimmed, &arr) == nil && len(arr) == 0
	}
	return false
}

func prepare(api API, raw []byte, allowed map[HostedTool]bool) (*prepared, *refusal) {
	obj, err := parseObject(raw)
	if err != nil {
		return nil, refuse(http.StatusBadRequest, "invalid_request", "%s", err)
	}
	model, ok := obj.string("model")
	if !ok || model == "" {
		return nil, refuse(http.StatusBadRequest, "invalid_request", "model is required")
	}
	for _, name := range refusedFields[api] {
		if v, exists := obj.get(name); exists && !isBlankField(name, v) {
			return nil, refuse(http.StatusBadRequest, "refused_field", "%s is not allowed through the Loftbox gateway", name)
		}
	}
	usedWebSearchOpt := false
	allowRemoteMCP := false
	if api == Completions {
		if v, exists := obj.get("web_search_options"); exists && !isBlankField("web_search_options", v) {
			if !allowed[ToolWebSearch] {
				return nil, refuse(http.StatusBadRequest, "refused_field", "web_search_options is not allowed for this key")
			}
			usedWebSearchOpt = true
		}
	}
	if api == Messages {
		if v, exists := obj.get("mcp_servers"); exists && !isBlankField("mcp_servers", v) {
			if !allowed[ToolRemoteMCP] {
				return nil, refuse(http.StatusBadRequest, "refused_field", "mcp_servers is not allowed for this key")
			}
			allowRemoteMCP = true
		}
		if v, exists := obj.get("container"); exists && !isBlankField("container", v) {
			if !allowed[ToolCodeExecution] {
				return nil, refuse(http.StatusBadRequest, "refused_field", "container is not allowed for this key")
			}
		}
	}
	if r := checkTools(api, obj, allowed); r != nil {
		return nil, r
	}
	if r := checkProviderFetches(raw, allowRemoteMCP); r != nil {
		return nil, r
	}
	obj.remove("service_tier")
	switch api {
	case Responses:
		obj.set("store", json.RawMessage("false"))
	case Completions:
		obj.remove("store")
	}
	p := &prepared{model: model, stream: obj.truthy("stream"), usedWebSearchOpt: usedWebSearchOpt}
	if api == Completions && p.stream {
		p.injectedUsage = ensureIncludeUsage(obj)
	}
	p.body = obj.bytes()
	return p, nil
}

func hostedToolForType(api API, kind string) (HostedTool, bool) {
	switch api {
	case Completions:
		if strings.HasPrefix(kind, "web_search") {
			return ToolWebSearch, true
		}
	case Responses:
		switch {
		case strings.HasPrefix(kind, "web_search"):
			return ToolWebSearch, true
		case strings.HasPrefix(kind, "web_fetch"):
			return ToolWebFetch, true
		case kind == "code_interpreter", strings.HasPrefix(kind, "code_execution"):
			return ToolCodeExecution, true
		case strings.HasPrefix(kind, "file_search"):
			return ToolFileSearch, true
		case kind == "mcp":
			return ToolRemoteMCP, true
		}
	case Messages:
		switch {
		case strings.HasPrefix(kind, "web_search"):
			return ToolWebSearch, true
		case strings.HasPrefix(kind, "web_fetch"):
			return ToolWebFetch, true
		case strings.HasPrefix(kind, "code_execution"):
			return ToolCodeExecution, true
		case strings.HasPrefix(kind, "file_search"):
			return ToolFileSearch, true
		case kind == "mcp", strings.HasPrefix(kind, "mcp_"):
			return ToolRemoteMCP, true
		}
	}
	return "", false
}

func checkTools(api API, obj *object, allowed map[HostedTool]bool) *refusal {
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
		if t, ok := tool["type"]; ok && !bytes.Equal(bytes.TrimSpace(t), []byte("null")) {
			if err := json.Unmarshal(t, &kind); err != nil {
				return refuse(http.StatusBadRequest, "invalid_request", "tools[%d].type must be a string", i)
			}
		}
		if plainFunction(api, kind) {
			continue
		}
		if mapped, ok := hostedToolForType(api, kind); ok && allowed[mapped] {
			continue
		}
		return refuse(http.StatusBadRequest, "provider_tool_refused", "tools[%d] has type %q: not allowed for this key", i, kind)
	}
	return nil
}

func plainFunction(api API, kind string) bool {
	if api == Messages {
		return kind == "" || kind == "custom"
	}
	return kind == "function"
}

type jsonFrame struct {
	isObj bool
	key   string
}

func checkProviderFetches(raw []byte, allowRemoteMCP bool) *refusal {
	dec := json.NewDecoder(bytes.NewReader(raw))
	var stack []jsonFrame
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
				stack = append(stack, jsonFrame{isObj: true})
				expectKey = true
			case '[':
				stack = append(stack, jsonFrame{isObj: false})
				expectKey = false
			default:
				stack = stack[:len(stack)-1]
				expectKey = len(stack) > 0 && stack[len(stack)-1].isObj
			}
			continue
		}
		if expectKey {
			key = tok.(string)
			stack[len(stack)-1].key = key
			expectKey = false
			continue
		}
		if s, ok := tok.(string); ok {
			inObj := len(stack) > 0 && stack[len(stack)-1].isObj
			inMCP := allowRemoteMCP && len(stack) > 0 && stack[0].key == "mcp_servers"
			if key == "file_id" && inObj {
				return refuse(http.StatusBadRequest, "provider_fetch_refused", "file_id references provider-stored files; send the content inline")
			}
			if mediaURLKeys[key] && !(inMCP && key == "url") && isRemoteURL(s) {
				return refuse(http.StatusBadRequest, "provider_fetch_refused", "%s points at a remote URL the provider would fetch; send the content inline", key)
			}
		}
		expectKey = len(stack) > 0 && stack[len(stack)-1].isObj
	}
}

func isRemoteURL(s string) bool {
	lower := strings.ToLower(strings.TrimSpace(s))
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "//")
}

func ensureIncludeUsage(obj *object) bool {
	opts := map[string]json.RawMessage{}
	if raw, ok := obj.get("stream_options"); ok {
		if json.Unmarshal(raw, &opts) != nil || opts == nil {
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
