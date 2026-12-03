package mcpsrv

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type toolSpec struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
	command     string
	buildParams func(map[string]any) (map[string]any, error)
}

func pointParams(args map[string]any) (map[string]any, error) {
	x, okX := numArg(args, "x")
	y, okY := numArg(args, "y")
	if !okX || !okY {
		return nil, errors.New("x and y must be numbers")
	}
	return map[string]any{"x": x, "y": y}, nil
}

func noParams(map[string]any) (map[string]any, error) { return map[string]any{}, nil }

func numArg(args map[string]any, key string) (float64, bool) {
	v, ok := args[key]
	if !ok {
		return 0, false
	}
	n, ok := v.(float64)
	return n, ok
}

func strArg(args map[string]any, key string) (string, bool) {
	v, ok := args[key]
	if !ok {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func schemaObj(props map[string]any, req ...string) map[string]any {
	out := map[string]any{"type": "object", "properties": props}
	if len(req) > 0 {
		out["required"] = req
	}
	return out
}

var xySchema = schemaObj(map[string]any{"x": map[string]any{"type": "number"}, "y": map[string]any{"type": "number"}}, "x", "y")

var tools = []toolSpec{
	{Name: "computer_screenshot", Description: "Take a screenshot of the 1280x800 desktop.", InputSchema: schemaObj(map[string]any{}), Annotations: map[string]any{"readOnlyHint": true}, command: "screenshot", buildParams: noParams},
	{Name: "computer_screen_size", Description: "Return the desktop screen dimensions.", InputSchema: schemaObj(map[string]any{}), Annotations: map[string]any{"readOnlyHint": true}, command: "get_screen_size", buildParams: noParams},
	{Name: "computer_cursor_position", Description: "Return the current cursor coordinates.", InputSchema: schemaObj(map[string]any{}), Annotations: map[string]any{"readOnlyHint": true}, command: "get_cursor_position", buildParams: noParams},
	{Name: "computer_click", Description: "Left-click at (x, y).", InputSchema: xySchema, Annotations: map[string]any{"readOnlyHint": false}, command: "left_click", buildParams: pointParams},
	{Name: "computer_double_click", Description: "Double-click at (x, y).", InputSchema: xySchema, Annotations: map[string]any{"readOnlyHint": false}, command: "double_click", buildParams: pointParams},
	{Name: "computer_right_click", Description: "Right-click at (x, y).", InputSchema: xySchema, Annotations: map[string]any{"readOnlyHint": false}, command: "right_click", buildParams: pointParams},
	{Name: "computer_move", Description: "Move the cursor to (x, y).", InputSchema: xySchema, Annotations: map[string]any{"readOnlyHint": false}, command: "move_cursor", buildParams: pointParams},
	{Name: "computer_drag", Description: "Drag the mouse to (x, y).", InputSchema: xySchema, Annotations: map[string]any{"readOnlyHint": false}, command: "drag_to", buildParams: pointParams},
	{
		Name: "computer_type", Description: "Type text on the keyboard.",
		InputSchema: schemaObj(map[string]any{"text": map[string]any{"type": "string"}}, "text"),
		Annotations: map[string]any{"readOnlyHint": false}, command: "type_text",
		buildParams: func(args map[string]any) (map[string]any, error) {
			s, ok := strArg(args, "text")
			if !ok {
				return nil, errors.New("text must be a string")
			}
			return map[string]any{"text": s}, nil
		},
	},
	{
		Name: "computer_key", Description: "Press one key. Use lowercase Linux key names such as enter, esc, tab, backspace, delete, space, up, down, left or right, or a single character. For combinations, use computer_hotkey.",
		InputSchema: schemaObj(map[string]any{"key": map[string]any{"type": "string"}}, "key"),
		Annotations: map[string]any{"readOnlyHint": false}, command: "press_key",
		buildParams: func(args map[string]any) (map[string]any, error) {
			k, ok := strArg(args, "key")
			if !ok {
				return nil, errors.New("key must be a string")
			}
			return map[string]any{"key": k}, nil
		},
	},
	{
		Name: "computer_hotkey", Description: "Press keys simultaneously. Use lowercase Linux key names; for example [\"ctrl\", \"l\"] or [\"ctrl\", \"shift\", \"t\"].",
		InputSchema: schemaObj(map[string]any{"keys": map[string]any{"type": "array", "items": map[string]any{"type": "string"}}}, "keys"),
		Annotations: map[string]any{"readOnlyHint": false}, command: "hotkey",
		buildParams: func(args map[string]any) (map[string]any, error) {
			raw, ok := args["keys"].([]any)
			if !ok {
				return nil, errors.New("keys must be an array of strings")
			}
			keys := make([]string, 0, len(raw))
			for _, item := range raw {
				s, ok := item.(string)
				if !ok {
					return nil, errors.New("keys must contain strings")
				}
				keys = append(keys, s)
			}
			return map[string]any{"keys": keys}, nil
		},
	},
	{
		Name: "computer_scroll", Description: "Scroll by (dx, dy).",
		InputSchema: schemaObj(map[string]any{"dx": map[string]any{"type": "number"}, "dy": map[string]any{"type": "number"}}, "dx", "dy"),
		Annotations: map[string]any{"readOnlyHint": false}, command: "scroll",
		buildParams: func(args map[string]any) (map[string]any, error) {
			dx, okX := numArg(args, "dx")
			dy, okY := numArg(args, "dy")
			if !okX || !okY {
				return nil, errors.New("dx and dy must be numbers")
			}
			return map[string]any{"x": dx, "y": dy}, nil
		},
	},
}

func findTool(name string) (toolSpec, bool) {
	for _, t := range tools {
		if t.Name == name {
			return t, true
		}
	}
	return toolSpec{}, false
}

func Run(ctx context.Context, in io.Reader, out io.Writer, gateURL string, client *http.Client) error {
	r := bufio.NewReaderSize(in, 64<<10)
	var writeMu sync.Mutex
	reply := func(resp rpcResponse) error {
		resp.JSONRPC = "2.0"
		data, err := json.Marshal(resp)
		if err != nil {
			return err
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		_, err = out.Write(append(data, '\n'))
		return err
	}
	gateURL = strings.TrimRight(gateURL, "/")
	for {
		line, err := r.ReadBytes('\n')
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			if werr := handleLine(ctx, trimmed, gateURL, client, reply); werr != nil {
				return werr
			}
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read mcp stdin: %w", err)
		}
	}
}

func handleLine(ctx context.Context, raw []byte, gateURL string, client *http.Client, reply func(rpcResponse) error) error {
	var req rpcRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		return reply(rpcResponse{ID: json.RawMessage("null"), Error: &rpcError{Code: -32700, Message: "parse error"}})
	}
	if len(req.ID) == 0 || bytes.Equal(bytes.TrimSpace(req.ID), []byte("null")) {
		return nil
	}
	switch req.Method {
	case "initialize":
		var init struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &init)
		ver := init.ProtocolVersion
		if ver == "" {
			ver = "2024-11-05"
		}
		return reply(rpcResponse{
			ID: req.ID,
			Result: map[string]any{
				"protocolVersion": ver,
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo":      map[string]any{"name": "loftbox-computer", "version": "0.1.0"},
			},
		})
	case "ping":
		return reply(rpcResponse{ID: req.ID, Result: map[string]any{}})
	case "tools/list":
		return reply(rpcResponse{ID: req.ID, Result: map[string]any{"tools": tools}})
	case "tools/call":
		res, rpcErr := callTool(ctx, req.Params, gateURL, client)
		return reply(rpcResponse{ID: req.ID, Result: res, Error: rpcErr})
	default:
		return reply(rpcResponse{ID: req.ID, Error: &rpcError{Code: -32601, Message: "method not found: " + req.Method}})
	}
}

func callTool(ctx context.Context, rawParams json.RawMessage, gateURL string, client *http.Client) (any, *rpcError) {
	var p struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(rawParams, &p); err != nil || p.Name == "" {
		return nil, &rpcError{Code: -32602, Message: "invalid tools/call params"}
	}
	spec, ok := findTool(p.Name)
	if !ok {
		return nil, &rpcError{Code: -32602, Message: "unknown tool: " + p.Name}
	}
	if p.Arguments == nil {
		p.Arguments = map[string]any{}
	}
	params, err := spec.buildParams(p.Arguments)
	if err != nil {
		return toolText(err.Error(), true), nil
	}
	body, err := json.Marshal(map[string]any{"command": spec.command, "params": params})
	if err != nil {
		return toolText(err.Error(), true), nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, gateURL+"/cmd", bytes.NewReader(body))
	if err != nil {
		return toolText(err.Error(), true), nil
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return toolText("computer gate unavailable: "+err.Error(), true), nil
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return toolText("read computer gate response: "+err.Error(), true), nil
	}
	return parseGateReply(resp.StatusCode, data), nil
}

func toolText(s string, isError bool) map[string]any {
	return map[string]any{
		"content": []any{map[string]any{"type": "text", "text": s}},
		"isError": isError,
	}
}

func parseGateReply(status int, raw []byte) map[string]any {
	var payload []byte
	for _, line := range strings.Split(string(raw), "\n") {
		if d, ok := strings.CutPrefix(strings.TrimSpace(line), "data:"); ok {
			payload = []byte(strings.TrimSpace(d))
		}
	}
	if len(payload) == 0 {
		trimmed := bytes.TrimSpace(raw)
		if json.Valid(trimmed) {
			payload = trimmed
		}
	}
	if len(payload) == 0 {
		return toolText(fmt.Sprintf("computer gate returned %d without a result", status), true)
	}
	var obj map[string]any
	if err := json.Unmarshal(payload, &obj); err != nil {
		return toolText("invalid computer gate reply", true)
	}
	success, _ := obj["success"].(bool)
	if !success {
		errMsg, _ := obj["error"].(string)
		if errMsg == "" {
			errMsg = "computer command failed"
		}
		return toolText(errMsg, true)
	}
	if img, ok := obj["image_data"].(string); ok && img != "" {
		return map[string]any{
			"content": []any{map[string]any{"type": "image", "data": img, "mimeType": "image/png"}},
			"isError": false,
		}
	}
	delete(obj, "success")
	rest, _ := json.Marshal(obj)
	return toolText(string(rest), false)
}
