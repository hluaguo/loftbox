package loftd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
)

type Kind string

const (
	Observe Kind = "observe"
	Input   Kind = "input"
	Exec    Kind = "exec"
	FS      Kind = "fs"
)

var aliases = map[string]string{
	"type": "type_text", "key": "press_key", "tap": "left_click", "click": "left_click",
	"shell": "run_command", "exec": "run_command", "read_file": "read_text", "write_file": "write_text",
	"ls": "list_dir", "mkdir": "create_dir", "rm": "delete_file", "rmdir": "delete_dir",
}

var kinds = map[string]Kind{}

func init() {
	for kind, names := range map[Kind][]string{
		Observe: {"version", "get_accessibility_tree", "find_element", "get_desktop_environment", "get_current_window_id",
			"get_application_windows", "get_window_name", "get_window_size", "get_window_position", "screenshot",
			"get_cursor_position", "get_screen_size", "get_desktop_state", "get_capture_scope_state"},
		Input: {"mouse_down", "mouse_up", "left_click", "right_click", "double_click", "move_cursor", "drag_to", "drag",
			"key_down", "key_up", "type_text", "press_key", "hotkey", "scroll", "scroll_down", "scroll_up", "scroll_direction",
			"copy_to_clipboard", "set_clipboard", "set_window_size", "set_window_position", "maximize_window",
			"minimize_window", "activate_window", "close_window", "multitouch_gesture"},
		Exec: {"run_command", "open", "launch", "diorama_cmd", "set_wallpaper", "escalate_capture_scope"},
		FS: {"file_exists", "directory_exists", "list_dir", "read_text", "write_text", "read_bytes", "write_bytes",
			"get_file_size", "delete_file", "create_dir", "delete_dir"},
	} {
		for _, n := range names {
			kinds[n] = kind
		}
	}
}

func Classify(command string) (string, Kind, bool) {
	if canonical, ok := aliases[command]; ok {
		command = canonical
	}
	k, ok := kinds[command]
	return command, k, ok
}

type Control struct {
	mu        sync.Mutex
	held      *lease
	lastInput time.Time
}

type lease struct{}

func (c *Control) Take() (func(), bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.held != nil {
		return nil, false
	}
	taken := &lease{}
	c.held = taken
	var once sync.Once
	release := func() {
		once.Do(func() {
			c.mu.Lock()
			defer c.mu.Unlock()
			if c.held == taken {
				c.held = nil
			}
		})
	}
	return release, true
}

func (c *Control) Held() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.held != nil
}

func (c *Control) Input(at time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if at.After(c.lastInput) {
		c.lastInput = at
	}
}

func (c *Control) LastInput() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.lastInput
}

type Gate struct {
	WakeDir  *confined.Root
	Allow    []Kind
	Control  *Control
	Upstream string
	Client   *http.Client
	Log      io.Writer
	Clock    clock.Clock
	logMu    sync.Mutex
}

type actionLine struct {
	TS       time.Time `json:"ts"`
	Kind     Kind      `json:"kind"`
	Action   string    `json:"action"`
	Decision string    `json:"decision"`
}

type command struct {
	Command string          `json:"command"`
	Params  json.RawMessage `json:"params,omitempty"`
}

func (g *Gate) blockedByControl(kind Kind) bool {
	return (kind == Input || kind == Exec) && g.Control.Held()
}

func (g *Gate) decide(ctx context.Context, cmd string, wake bool) (string, Kind, string) {
	canonical, kind, known := Classify(cmd)
	reason := ""
	switch {
	case !known:
		reason = "unknown_command"
	case !slices.Contains(g.Allow, kind):
		reason = "kind_not_allowed"
	case g.blockedByControl(kind):
		reason = "human_has_control"
	case wake && !g.ready(ctx):
		reason = "computer_server_unavailable"
	case wake && g.blockedByControl(kind):
		reason = "human_has_control"
	}
	decision := "allow"
	if reason != "" {
		decision = "deny:" + reason
	}
	g.logMu.Lock()
	defer g.logMu.Unlock()
	line, _ := json.Marshal(actionLine{TS: g.Clock.Now().UTC(), Kind: kind, Action: canonical, Decision: decision})
	_, _ = g.Log.Write(append(line, '\n'))
	return canonical, kind, reason
}

type cuaResult struct {
	Success bool   `json:"success"`
	Error   string `json:"error"`
}

func denial(reason string) []byte {
	data, _ := json.Marshal(cuaResult{Success: false, Error: reason})
	return data
}

func (g *Gate) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /cmd", g.cmd)
	mux.HandleFunc("GET /ws", g.ws)
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) { g.forward(w, r, nil) })
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write(denial("not_allowed_through_the_loftbox_gate"))
	})
	return mux
}

func (g *Gate) cmd(w http.ResponseWriter, r *http.Request) {
	var c command
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(&c); err != nil || c.Command == "" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write(denial("invalid_command"))
		return
	}
	canonical, _, reason := g.decide(r.Context(), c.Command, true)
	if reason != "" {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "data: %s\n\n", denial(reason))
		return
	}
	c.Command = canonical
	body, _ := json.Marshal(c)
	g.forward(w, r, body)
}

func requestDesktopWake(dir *confined.Root) error {
	marker, err := dir.OpenAppend("request", 0600)
	if err != nil {
		return fmt.Errorf("request desktop wake: %w", err)
	}
	if err := marker.Close(); err != nil {
		return fmt.Errorf("close desktop wake request: %w", err)
	}
	return nil
}

func (g *Gate) ready(ctx context.Context) bool {
	if g.WakeDir == nil {
		return true
	}
	if err := requestDesktopWake(g.WakeDir); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for probe(ctx, g.Client, g.Upstream+"/status") != nil {
		if err := clock.Wait(ctx, g.Clock, 200*time.Millisecond); err != nil {
			return false
		}
	}
	return true
}

func (g *Gate) forward(w http.ResponseWriter, r *http.Request, body []byte) {
	req, err := http.NewRequestWithContext(r.Context(), r.Method, g.Upstream+r.URL.Path, bytes.NewReader(body))
	if err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.Client.Do(req)
	if err != nil {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "data: %s\n\n", denial("computer_server_unavailable"))
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

func (g *Gate) ws(w http.ResponseWriter, r *http.Request) {
	client, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	client.SetReadLimit(64 << 20)
	defer client.CloseNow()
	ctx := r.Context()
	upURL := "ws" + g.Upstream[len("http"):] + "/ws"
	var upstream *websocket.Conn
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var writeMu sync.Mutex
	send := func(typ websocket.MessageType, data []byte) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		return client.Write(ctx, typ, data)
	}

	for {
		_, data, err := client.Read(ctx)
		if err != nil {
			return
		}
		var c command
		if json.Unmarshal(data, &c) != nil || c.Command == "" {
			if send(websocket.MessageText, denial("invalid_command")) != nil {
				return
			}
			continue
		}
		canonical, _, reason := g.decide(ctx, c.Command, upstream == nil)
		if reason != "" {
			if send(websocket.MessageText, denial(reason)) != nil {
				return
			}
			continue
		}
		c.Command = canonical
		out, _ := json.Marshal(c)
		if upstream == nil {
			upstream, _, err = websocket.Dial(ctx, upURL, &websocket.DialOptions{HTTPClient: g.Client})
			if err != nil {
				_ = send(websocket.MessageText, denial("computer_server_unavailable"))
				return
			}
			upstream.SetReadLimit(64 << 20)
			defer upstream.CloseNow()
			go func() {
				defer cancel()
				for {
					typ, data, err := upstream.Read(ctx)
					if err != nil || send(typ, data) != nil {
						return
					}
				}
			}()
		}
		if upstream.Write(ctx, websocket.MessageText, out) != nil {
			return
		}
	}
}
