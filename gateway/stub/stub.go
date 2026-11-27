package stub

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"

	"loftbox/internal/shared/httpx"
)

const ToolResultReply = "stub saw the tool result"

const TextReply = "stub reply"

type Seen struct {
	Path   string
	Header http.Header
	Body   map[string]json.RawMessage
}

type Stub struct {
	mu       sync.Mutex
	prefixes map[[32]byte]bool
	seen     []Seen
}

func New() *Stub { return &Stub{prefixes: map[[32]byte]bool{}} }

func (s *Stub) Requests() []Seen {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Seen(nil), s.seen...)
}

func (s *Stub) Handler() http.Handler {
	mux := http.NewServeMux()
	for _, p := range []string{"/chat/completions", "/v1/chat/completions"} {
		mux.HandleFunc("POST "+p, s.serve(completions{}))
	}
	for _, p := range []string{"/responses", "/v1/responses"} {
		mux.HandleFunc("POST "+p, s.serve(responses{}))
	}
	mux.HandleFunc("POST /v1/messages", s.serve(messages{}))
	return mux
}

type turn struct {
	model      string
	stream     bool
	tool       string
	hosted     []string
	mcpBlock   bool
	toolResult bool
	usage      usage
}

type usage struct {
	prompt, cached, written, output int64
}

type convInfo struct {
	msgs       []json.RawMessage
	tools      []string
	hosted     []string
	mcpBlock   bool
	toolResult bool
}

type format interface {
	conversation(body map[string]json.RawMessage) convInfo
	write(w http.ResponseWriter, t turn)
}

func (s *Stub) serve(f format) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "read body")
			return
		}
		var body map[string]json.RawMessage
		if err := json.Unmarshal(raw, &body); err != nil {
			httpx.Error(w, http.StatusBadRequest, "body must be a JSON object")
			return
		}
		var t turn
		_ = json.Unmarshal(body["model"], &t.model)
		_ = json.Unmarshal(body["stream"], &t.stream)
		info := f.conversation(body)
		if len(info.tools) > 0 && !info.toolResult {
			t.tool = info.tools[0]
		}
		t.hosted = info.hosted
		t.mcpBlock = info.mcpBlock
		t.toolResult = info.toolResult
		t.usage = s.meter(info.msgs, len(raw), strings.Contains(string(raw), `"cache_control"`))
		s.mu.Lock()
		s.seen = append(s.seen, Seen{Path: r.URL.Path, Header: r.Header.Clone(), Body: body})
		s.mu.Unlock()
		f.write(w, t)
	}
}

func (s *Stub) meter(msgs []json.RawMessage, size int, marked bool) usage {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := sha256.New()
	var cachedBytes int
	total := 0
	for i, m := range msgs {
		h.Write(m)
		total += len(m)
		var key [32]byte
		copy(key[:], h.Sum(nil))
		if i < len(msgs)-1 && s.prefixes[key] {
			cachedBytes = total
		}
		s.prefixes[key] = true
	}
	u := usage{prompt: int64(size/4 + 1), output: 7}
	u.cached = min(int64(cachedBytes/4), u.prompt)
	if marked {
		u.written = u.prompt - u.cached
	}
	return u
}

func sse(w http.ResponseWriter, event string, v any) {
	data, _ := json.Marshal(v)
	if event != "" {
		fmt.Fprintf(w, "event: %s\n", event)
	}
	fmt.Fprintf(w, "data: %s\n\n", data)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func startSSE(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
}

func reply(t turn) string {
	if t.toolResult {
		return ToolResultReply
	}
	return TextReply
}

type completions struct{}

func (completions) conversation(body map[string]json.RawMessage) convInfo {
	var msgs []json.RawMessage
	_ = json.Unmarshal(body["messages"], &msgs)
	var tools []struct {
		Type     string `json:"type"`
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	}
	_ = json.Unmarshal(body["tools"], &tools)
	var names []string
	for _, t := range tools {
		if t.Type == "" || t.Type == "function" {
			names = append(names, t.Function.Name)
		}
	}
	result := false
	for _, m := range msgs {
		var msg struct {
			Role string `json:"role"`
		}
		_ = json.Unmarshal(m, &msg)
		result = result || msg.Role == "tool"
	}
	return convInfo{msgs: msgs, tools: names, toolResult: result}
}

func (completions) write(w http.ResponseWriter, t turn) {
	u := map[string]any{
		"prompt_tokens":         t.usage.prompt,
		"completion_tokens":     t.usage.output,
		"total_tokens":          t.usage.prompt + t.usage.output,
		"prompt_tokens_details": map[string]int64{"cached_tokens": t.usage.cached},
	}
	msg := map[string]any{"role": "assistant", "content": reply(t)}
	finish := "stop"
	if t.tool != "" {
		msg = map[string]any{"role": "assistant", "content": nil, "tool_calls": []any{map[string]any{
			"index": 0, "id": "call_stub", "type": "function",
			"function": map[string]string{"name": t.tool, "arguments": "{}"},
		}}}
		finish = "tool_calls"
	}
	base := map[string]any{"id": "chatcmpl-stub", "object": "chat.completion", "created": 0, "model": t.model}
	if !t.stream {
		base["choices"] = []any{map[string]any{"index": 0, "message": msg, "finish_reason": finish}}
		base["usage"] = u
		httpx.WriteJSON(w, http.StatusOK, base)
		return
	}
	startSSE(w)
	chunk := func(delta any, finish any) map[string]any {
		return map[string]any{"id": "chatcmpl-stub", "object": "chat.completion.chunk", "created": 0, "model": t.model,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}}}
	}
	sse(w, "", chunk(map[string]any{"role": "assistant", "content": ""}, nil))
	if t.tool != "" {
		sse(w, "", chunk(map[string]any{"tool_calls": msg["tool_calls"]}, nil))
	} else {
		for _, word := range strings.SplitAfter(reply(t), " ") {
			sse(w, "", chunk(map[string]any{"content": word}, nil))
		}
	}
	sse(w, "", chunk(map[string]any{}, finish))
	sse(w, "", map[string]any{"id": "chatcmpl-stub", "object": "chat.completion.chunk", "created": 0, "model": t.model, "choices": []any{}, "usage": u})
	fmt.Fprint(w, "data: [DONE]\n\n")
}

type responses struct{}

func responsesHostedItem(kind string) string {
	switch {
	case strings.HasPrefix(kind, "web_search"):
		return "web_search_call"
	case strings.HasPrefix(kind, "web_fetch"):
		return "web_fetch_call"
	case kind == "code_interpreter", strings.HasPrefix(kind, "code_execution"):
		return "code_interpreter_call"
	case strings.HasPrefix(kind, "file_search"):
		return "file_search_call"
	case kind == "mcp":
		return "mcp_call"
	}
	return ""
}

func (responses) conversation(body map[string]json.RawMessage) convInfo {
	var input []json.RawMessage
	if json.Unmarshal(body["input"], &input) != nil {
		input = []json.RawMessage{body["input"]}
	}
	if inst, ok := body["instructions"]; ok {
		input = append([]json.RawMessage{inst}, input...)
	}
	var tools []struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	_ = json.Unmarshal(body["tools"], &tools)
	var names, hosted []string
	for _, t := range tools {
		if t.Type == "" || t.Type == "function" {
			names = append(names, t.Name)
		} else if callType := responsesHostedItem(t.Type); callType != "" {
			hosted = append(hosted, callType)
		}
	}
	result := false
	for _, item := range input {
		var it struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal(item, &it)
		result = result || it.Type == "function_call_output"
	}
	return convInfo{msgs: input, tools: names, hosted: hosted, toolResult: result}
}

func (responses) write(w http.ResponseWriter, t turn) {
	u := map[string]any{
		"input_tokens":          t.usage.prompt,
		"output_tokens":         t.usage.output,
		"total_tokens":          t.usage.prompt + t.usage.output,
		"input_tokens_details":  map[string]int64{"cached_tokens": t.usage.cached},
		"output_tokens_details": map[string]int64{"reasoning_tokens": 0},
	}
	var items []any
	for i, kind := range t.hosted {
		items = append(items, map[string]any{"type": kind, "id": fmt.Sprintf("ht_%d", i), "status": "completed"})
	}
	mainItem := map[string]any{"type": "message", "id": "msg_stub", "status": "completed", "role": "assistant",
		"content": []any{map[string]any{"type": "output_text", "text": reply(t), "annotations": []any{}}}}
	if t.tool != "" {
		mainItem = map[string]any{"type": "function_call", "id": "fc_stub", "call_id": "call_stub", "name": t.tool, "arguments": "{}", "status": "completed"}
	}
	items = append(items, mainItem)
	resp := func(status string, output []any, usage any) map[string]any {
		return map[string]any{"id": "resp_stub", "object": "response", "created_at": 0, "status": status, "model": t.model, "output": output, "usage": usage}
	}
	if !t.stream {
		httpx.WriteJSON(w, http.StatusOK, resp("completed", items, u))
		return
	}
	startSSE(w)
	seq := 0
	ev := func(name string, v map[string]any) {
		v["type"] = name
		v["sequence_number"] = seq
		seq++
		sse(w, name, v)
	}
	ev("response.created", map[string]any{"response": resp("in_progress", []any{}, nil)})
	outIdx := 0
	for i, kind := range t.hosted {
		ht := map[string]any{"type": kind, "id": fmt.Sprintf("ht_%d", i), "status": "completed"}
		ev("response.output_item.added", map[string]any{"output_index": outIdx, "item": ht})
		ev("response.output_item.done", map[string]any{"output_index": outIdx, "item": ht})
		outIdx++
	}
	if t.tool != "" {
		pending := map[string]any{"type": "function_call", "id": "fc_stub", "call_id": "call_stub", "name": t.tool, "arguments": "", "status": "in_progress"}
		ev("response.output_item.added", map[string]any{"output_index": outIdx, "item": pending})
		ev("response.function_call_arguments.delta", map[string]any{"output_index": outIdx, "item_id": "fc_stub", "delta": "{}"})
		ev("response.function_call_arguments.done", map[string]any{"output_index": outIdx, "item_id": "fc_stub", "arguments": "{}"})
	} else {
		pending := map[string]any{"type": "message", "id": "msg_stub", "status": "in_progress", "role": "assistant", "content": []any{}}
		ev("response.output_item.added", map[string]any{"output_index": outIdx, "item": pending})
		ev("response.content_part.added", map[string]any{"output_index": outIdx, "item_id": "msg_stub", "content_index": 0, "part": map[string]any{"type": "output_text", "text": "", "annotations": []any{}}})
		for _, word := range strings.SplitAfter(reply(t), " ") {
			ev("response.output_text.delta", map[string]any{"output_index": outIdx, "item_id": "msg_stub", "content_index": 0, "delta": word})
		}
		ev("response.output_text.done", map[string]any{"output_index": outIdx, "item_id": "msg_stub", "content_index": 0, "text": reply(t)})
		ev("response.content_part.done", map[string]any{"output_index": outIdx, "item_id": "msg_stub", "content_index": 0, "part": mainItem["content"].([]any)[0]})
	}
	ev("response.output_item.done", map[string]any{"output_index": outIdx, "item": mainItem})
	ev("response.completed", map[string]any{"response": resp("completed", items, u)})
}

type messages struct{}

func messagesServerToolKey(kind string) string {
	switch {
	case strings.HasPrefix(kind, "web_search"):
		return "web_search_requests"
	case strings.HasPrefix(kind, "web_fetch"):
		return "web_fetch_requests"
	case strings.HasPrefix(kind, "code_execution"):
		return "code_execution_requests"
	case strings.HasPrefix(kind, "file_search"):
		return "file_search_requests"
	case kind == "mcp", strings.HasPrefix(kind, "mcp_"):
		return "mcp_requests"
	}
	return ""
}

func (messages) conversation(body map[string]json.RawMessage) convInfo {
	var msgs []json.RawMessage
	_ = json.Unmarshal(body["messages"], &msgs)
	if sys, ok := body["system"]; ok {
		msgs = append([]json.RawMessage{sys}, msgs...)
	}
	var tools []struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	_ = json.Unmarshal(body["tools"], &tools)
	var names, hosted []string
	for _, t := range tools {
		if t.Type == "" || t.Type == "custom" {
			names = append(names, t.Name)
		} else if key := messagesServerToolKey(t.Type); key != "" {
			hosted = append(hosted, key)
		}
	}
	var mcpServers []json.RawMessage
	_ = json.Unmarshal(body["mcp_servers"], &mcpServers)
	return convInfo{
		msgs:       msgs,
		tools:      names,
		hosted:     hosted,
		mcpBlock:   len(mcpServers) > 0,
		toolResult: strings.Contains(string(body["messages"]), `"tool_result"`),
	}
}

func (messages) write(w http.ResponseWriter, t turn) {
	input := t.usage.prompt - t.usage.cached - t.usage.written
	u := map[string]any{
		"input_tokens":                input,
		"cache_read_input_tokens":     t.usage.cached,
		"cache_creation_input_tokens": t.usage.written,
		"output_tokens":               t.usage.output,
	}
	serverUsage := map[string]int64{}
	for _, k := range t.hosted {
		serverUsage[k]++
	}
	if t.mcpBlock {
		serverUsage["mcp_requests"]++
	}
	if len(serverUsage) > 0 {
		u["server_tool_use"] = serverUsage
	}
	var blocks []any
	if t.mcpBlock {
		blocks = append(blocks, map[string]any{"type": "mcp_tool_use", "id": "mcptoolu_stub", "name": "remote", "server_name": "stub", "input": map[string]any{}})
	}
	block := map[string]any{"type": "text", "text": reply(t)}
	stop := "end_turn"
	if t.tool != "" {
		block = map[string]any{"type": "tool_use", "id": "toolu_stub", "name": t.tool, "input": map[string]any{}}
		stop = "tool_use"
	}
	blocks = append(blocks, block)
	msg := map[string]any{"id": "msg_stub", "type": "message", "role": "assistant", "model": t.model, "stop_reason": stop, "stop_sequence": nil}
	if !t.stream {
		msg["content"] = blocks
		msg["usage"] = u
		httpx.WriteJSON(w, http.StatusOK, msg)
		return
	}
	startSSE(w)
	msg["content"] = []any{}
	msg["stop_reason"] = nil
	msg["usage"] = map[string]int64{"input_tokens": input, "cache_read_input_tokens": t.usage.cached, "cache_creation_input_tokens": t.usage.written, "output_tokens": 1}
	sse(w, "message_start", map[string]any{"type": "message_start", "message": msg})
	idx := 0
	if t.mcpBlock {
		sse(w, "content_block_start", map[string]any{"type": "content_block_start", "index": idx, "content_block": map[string]any{"type": "mcp_tool_use", "id": "mcptoolu_stub", "name": "remote", "server_name": "stub", "input": map[string]any{}}})
		sse(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
		idx++
	}
	if t.tool != "" {
		sse(w, "content_block_start", map[string]any{"type": "content_block_start", "index": idx, "content_block": map[string]any{"type": "tool_use", "id": "toolu_stub", "name": t.tool, "input": map[string]any{}}})
		sse(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": idx, "delta": map[string]any{"type": "input_json_delta", "partial_json": "{}"}})
	} else {
		sse(w, "content_block_start", map[string]any{"type": "content_block_start", "index": idx, "content_block": map[string]any{"type": "text", "text": ""}})
		for _, word := range strings.SplitAfter(reply(t), " ") {
			sse(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": idx, "delta": map[string]any{"type": "text_delta", "text": word}})
		}
	}
	sse(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": idx})
	deltaUsage := map[string]any{"output_tokens": t.usage.output}
	if len(serverUsage) > 0 {
		deltaUsage["server_tool_use"] = serverUsage
	}
	sse(w, "message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": stop, "stop_sequence": nil}, "usage": deltaUsage})
	sse(w, "message_stop", map[string]any{"type": "message_stop"})
}
