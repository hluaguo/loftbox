package mcpsrv_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/guest/mcpsrv"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
)

func runMCP(t *testing.T, gateURL string, requests ...string) []map[string]any {
	t.Helper()
	var out bytes.Buffer
	in := strings.NewReader(strings.Join(requests, "\n") + "\n")
	if err := mcpsrv.Run(t.Context(), in, &out, gateURL, httpx.Client(5*time.Second)); err != nil {
		t.Fatal(err)
	}
	var resps []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		if line == "" {
			continue
		}
		var obj map[string]any
		if err := json.Unmarshal([]byte(line), &obj); err != nil {
			t.Fatalf("bad mcp line %q: %v", line, err)
		}
		resps = append(resps, obj)
	}
	return resps
}

func TestKeyboardSchemaUsesLinuxKeyNames(t *testing.T) {
	response := runMCP(t, "http://unused", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)[0]
	list := response["result"].(map[string]any)["tools"].([]any)
	for _, item := range list {
		tool := item.(map[string]any)
		if tool["name"] != "computer_key" {
			continue
		}
		// Cua's Linux handler passes special keys to pynput.keyboard.Key.
		// X11 names (Return/Escape) and chord strings (ctrl+l) are rejected.
		description := tool["description"].(string)
		if !strings.Contains(description, "enter") || !strings.Contains(description, "esc") || !strings.Contains(description, "computer_hotkey") {
			t.Fatalf("keyboard guidance omits Linux names or chord tool: %s", description)
		}
		if strings.Contains(description, "Return") || strings.Contains(description, "ctrl+l") {
			t.Fatalf("keyboard guidance advertises unsupported input: %s", description)
		}
		return
	}
	t.Fatal("computer_key missing")
}

func TestComputerMCPToolsAndGateDenials(t *testing.T) {
	cua := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Command string         `json:"command"`
			Params  map[string]any `json:"params"`
		}
		json.NewDecoder(r.Body).Decode(&req)
		switch req.Command {
		case "screenshot":
			fmt.Fprint(w, "data: {\"success\":true,\"image_data\":\"aW1n\",\"format\":\"png\"}\n\n")
		default:
			fmt.Fprintf(w, "data: {\"success\":true,\"ran\":%q}\n\n", req.Command)
		}
	}))
	defer cua.Close()

	control := &loftd.Control{}
	gate := &loftd.Gate{Allow: []loftd.Kind{loftd.Observe, loftd.Input}, Control: control, Upstream: cua.URL, Client: httpx.Client(2 * time.Second), Log: io.Discard, Clock: clock.Real{}}
	gateSrv := httptest.NewServer(gate.Handler())
	defer gateSrv.Close()

	resps := runMCP(t, gateSrv.URL,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"computer_screenshot","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"computer_click","arguments":{"x":10,"y":20}}}`,
	)
	if len(resps) != 4 {
		t.Fatalf("got %d responses: %+v", len(resps), resps)
	}
	list := resps[1]["result"].(map[string]any)["tools"].([]any)
	if len(list) != 12 {
		t.Fatalf("got %d tools, want 12", len(list))
	}
	shot := resps[2]["result"].(map[string]any)
	shotContent := shot["content"].([]any)[0].(map[string]any)
	if shot["isError"] != false || shotContent["type"] != "image" || shotContent["data"] != "aW1n" || shotContent["mimeType"] != "image/png" {
		t.Fatalf("screenshot result = %+v", shot)
	}
	click := resps[3]["result"].(map[string]any)
	if click["isError"] != false || !strings.Contains(click["content"].([]any)[0].(map[string]any)["text"].(string), "left_click") {
		t.Fatalf("click result = %+v", click)
	}

	release, taken := control.Take()
	if !taken {
		t.Fatal("the computer server test could not take control of a free desktop")
	}
	denied := runMCP(t, gateSrv.URL, `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"computer_type","arguments":{"text":"hi"}}}`)[0]["result"].(map[string]any)
	release()
	if denied["isError"] != true || denied["content"].([]any)[0].(map[string]any)["text"] != "human_has_control" {
		t.Fatalf("takeover denial = %+v", denied)
	}
}
