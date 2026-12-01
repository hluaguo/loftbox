package acp_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
)

type fakeRPC struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *acp.RPCError   `json:"error,omitempty"`
}

type fakeMockAgent struct {
	t         *testing.T
	sock      string
	supportsL bool

	mu         sync.Mutex
	ln         net.Listener
	accepts    atomic.Int32
	initParams *acp.InitializeParams
	newParams  *acp.NewSessionParams
	loadCount  atomic.Int32
	cancelSeen atomic.Int32
	authSeen   string
	setConfig  []acp.SetConfigOptionParams
	history    []json.RawMessage

	promptHook  func(sendNotify func(any), callClient func(string, any, any) error, params acp.PromptParams) (acp.PromptResult, error)
	authHook    func(callClient func(string, any, any) error, notify func(string, any)) error
	newErr      *acp.RPCError
	promptErr   *acp.RPCError
	cancelHook  func()
	listHook    func(acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError)
	accountHook func(string, json.RawMessage) (any, *acp.RPCError)
	loadErr     *acp.RPCError

	activeMu    sync.Mutex
	activeConns []net.Conn
}

func startFakeAgent(t *testing.T, sock string, supportsLoad bool) *fakeMockAgent {
	t.Helper()
	m := &fakeMockAgent{t: t, sock: sock, supportsL: supportsLoad}
	if err := m.relisten(); err != nil {
		t.Fatalf("listen %s: %v", sock, err)
	}
	t.Cleanup(func() {
		m.dropConnections()
		m.mu.Lock()
		if m.ln != nil {
			_ = m.ln.Close()
		}
		m.mu.Unlock()
	})
	return m
}

func (m *fakeMockAgent) relisten() error {
	_ = os.Remove(m.sock)
	ln, err := addr.ListenUnix(m.t.Context(), m.sock)
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.ln = ln
	m.mu.Unlock()
	go m.acceptLoop(ln)
	return nil
}

func (m *fakeMockAgent) dropConnections() {
	m.mu.Lock()
	if m.ln != nil {
		_ = m.ln.Close()
		m.ln = nil
	}
	m.mu.Unlock()
	m.activeMu.Lock()
	conns := m.activeConns
	m.activeConns = nil
	m.activeMu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (m *fakeMockAgent) acceptLoop(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		m.accepts.Add(1)
		m.activeMu.Lock()
		m.activeConns = append(m.activeConns, c)
		m.activeMu.Unlock()
		go m.serveConn(c)
	}
}

func (m *fakeMockAgent) serveConn(c net.Conn) {
	defer c.Close()
	var writeMu sync.Mutex
	var pendMu sync.Mutex
	pending := make(map[string]chan fakeRPC)
	var nextID atomic.Int64

	writeMsg := func(msg fakeRPC) error {
		b, err := json.Marshal(msg)
		if err != nil {
			return err
		}
		b = append(b, '\n')
		writeMu.Lock()
		defer writeMu.Unlock()
		_, err = c.Write(b)
		return err
	}
	sendUpdate := func(sessionID string, upd any) {
		raw, _ := json.Marshal(upd)
		m.mu.Lock()
		m.history = append(m.history, raw)
		m.mu.Unlock()
		params, _ := json.Marshal(map[string]any{
			"sessionId": sessionID,
			"update":    json.RawMessage(raw),
		})
		_ = writeMsg(fakeRPC{JSONRPC: "2.0", Method: "session/update", Params: params})
	}
	callClient := func(method string, params any, out any) error {
		idVal := nextID.Add(1)
		idBytes, _ := json.Marshal(idVal)
		idKey := string(idBytes)
		ch := make(chan fakeRPC, 1)
		pendMu.Lock()
		pending[idKey] = ch
		pendMu.Unlock()
		pBytes, _ := json.Marshal(params)
		if err := writeMsg(fakeRPC{JSONRPC: "2.0", ID: idBytes, Method: method, Params: pBytes}); err != nil {
			return err
		}
		rep := <-ch
		if rep.Error != nil {
			return rep.Error
		}
		if out != nil && len(rep.Result) > 0 {
			return json.Unmarshal(rep.Result, out)
		}
		return nil
	}

	reader := bufio.NewReader(c)
	for {
		line, err := reader.ReadBytes('\n')
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			var msg fakeRPC
			if uerr := json.Unmarshal(trimmed, &msg); uerr == nil {
				if msg.Method == "" && len(bytes.TrimSpace(msg.ID)) > 0 {
					pendMu.Lock()
					key := string(bytes.TrimSpace(msg.ID))
					ch := pending[key]
					delete(pending, key)
					pendMu.Unlock()
					if ch != nil {
						ch <- msg
					}
				} else if msg.Method != "" {
					go m.handleRPC(msg, writeMsg, sendUpdate, callClient)
				}
			}
		}
		if err != nil {
			return
		}
	}
}

func (m *fakeMockAgent) handleRPC(
	msg fakeRPC,
	writeMsg func(fakeRPC) error,
	sendUpdate func(string, any),
	callClient func(string, any, any) error,
) {
	reply := func(res any, rerr *acp.RPCError) {
		if len(bytes.TrimSpace(msg.ID)) == 0 {
			return
		}
		var raw json.RawMessage
		if res != nil {
			raw, _ = json.Marshal(res)
		}
		_ = writeMsg(fakeRPC{JSONRPC: "2.0", ID: msg.ID, Result: raw, Error: rerr})
	}

	switch msg.Method {
	case "initialize":
		var p acp.InitializeParams
		_ = json.Unmarshal(msg.Params, &p)
		m.mu.Lock()
		m.initParams = &p
		caps := acp.SessionCapabilities{}
		accountManagement := m.accountHook != nil
		if m.listHook != nil {
			caps.List = &struct{}{}
		}
		m.mu.Unlock()
		reply(acp.InitializeResult{
			ProtocolVersion: acp.ProtocolVersion,
			AgentCapabilities: acp.AgentCapabilities{
				LoadSession:         m.supportsL,
				Meta:                acp.AgentCapabilityMeta{LoftboxAccount: accountManagement},
				SessionCapabilities: caps,
			},
			AuthMethods: []acp.AuthMethod{
				{ID: "oauth", Name: "Sign in", Meta: json.RawMessage(`{"api-key":{"provider":"openai"}}`)},
				{ID: "cli", Name: "Sign in in a terminal", Type: "terminal", Args: []string{`printf '__SIGNED_IN_%s__\n' "$AUTH_MODE"`}, Env: map[string]string{"AUTH_MODE": "claudeai"}},
			},
		}, nil)

	case "_loftbox/account/read", "_loftbox/account/logout", "_loftbox/account/cancelLogin":
		m.mu.Lock()
		hook := m.accountHook
		m.mu.Unlock()
		if hook == nil {
			reply(nil, &acp.RPCError{Code: -32601, Message: "unknown method"})
			return
		}
		result, err := hook(msg.Method, msg.Params)
		reply(result, err)

	case "authenticate":
		var p acp.AuthenticateParams
		_ = json.Unmarshal(msg.Params, &p)
		m.mu.Lock()
		m.authSeen = p.MethodID
		ahook := m.authHook
		m.mu.Unlock()
		if ahook != nil {
			notify := func(method string, params any) {
				raw, _ := json.Marshal(params)
				_ = writeMsg(fakeRPC{JSONRPC: "2.0", Method: method, Params: raw})
			}
			if err := ahook(callClient, notify); err != nil {
				reply(nil, &acp.RPCError{Code: -32000, Message: err.Error()})
				return
			}
		}
		reply(map[string]any{}, nil)

	case "session/new":
		var p acp.NewSessionParams
		_ = json.Unmarshal(msg.Params, &p)
		m.mu.Lock()
		m.newParams = &p
		newErr := m.newErr
		m.mu.Unlock()
		if newErr != nil {
			reply(nil, newErr)
			return
		}
		opt, _ := json.Marshal(map[string]any{
			"id":           "model",
			"name":         "Model",
			"category":     "model",
			"type":         "select",
			"currentValue": "gpt-test",
			"options":      []map[string]any{{"value": "gpt-test", "name": "GPT Test"}},
		})
		reply(acp.NewSessionResult{
			SessionID:     "agent-s1",
			ConfigOptions: []json.RawMessage{opt},
		}, nil)

	case "session/list":
		var p acp.ListSessionsParams
		_ = json.Unmarshal(msg.Params, &p)
		m.mu.Lock()
		hook := m.listHook
		m.mu.Unlock()
		if hook == nil {
			m.t.Error("session/list called without advertised capability")
			reply(nil, &acp.RPCError{Code: -32601, Message: "unknown method"})
			return
		}
		res, err := hook(p)
		reply(res, err)

	case "session/load":
		var p acp.LoadSessionParams
		_ = json.Unmarshal(msg.Params, &p)
		m.loadCount.Add(1)
		m.mu.Lock()
		hist := slices.Clone(m.history)
		loadErr := m.loadErr
		m.mu.Unlock()
		for _, upd := range hist {
			params, _ := json.Marshal(map[string]any{
				"sessionId": p.SessionID,
				"update":    upd,
			})
			_ = writeMsg(fakeRPC{JSONRPC: "2.0", Method: "session/update", Params: params})
		}
		if loadErr != nil {
			reply(nil, loadErr)
			return
		}
		opt, _ := json.Marshal(map[string]any{
			"id":           "model",
			"name":         "Model",
			"category":     "model",
			"type":         "select",
			"currentValue": "gpt-test",
			"options":      []map[string]any{{"value": "gpt-test", "name": "GPT Test"}},
		})
		reply(acp.LoadSessionResult{ConfigOptions: []json.RawMessage{opt}}, nil)

	case "session/prompt":
		var p acp.PromptParams
		_ = json.Unmarshal(msg.Params, &p)
		update := func(value any) { sendUpdate(p.SessionID, value) }
		m.mu.Lock()
		hook := m.promptHook
		promptErr := m.promptErr
		m.mu.Unlock()
		if promptErr != nil {
			reply(nil, promptErr)
			return
		}
		if hook != nil {
			res, err := hook(update, callClient, p)
			if err != nil {
				reply(nil, &acp.RPCError{Code: -32603, Message: err.Error()})
				return
			}
			reply(res, nil)
			return
		}
		update(map[string]any{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]any{"type": "text", "text": "hello back"},
		})
		reply(acp.PromptResult{StopReason: "end_turn"}, nil)

	case "session/cancel":
		m.cancelSeen.Add(1)
		m.mu.Lock()
		chook := m.cancelHook
		m.mu.Unlock()
		if chook != nil {
			chook()
		}

	case "session/set_config_option":
		var p acp.SetConfigOptionParams
		_ = json.Unmarshal(msg.Params, &p)
		m.mu.Lock()
		m.setConfig = append(m.setConfig, p)
		m.mu.Unlock()
		opt, _ := json.Marshal(map[string]any{
			"id":           p.ConfigID,
			"name":         "Model",
			"type":         "select",
			"currentValue": p.Value,
			"options":      []map[string]any{{"value": p.Value, "name": p.Value}},
		})
		reply(acp.SetConfigOptionResult{ConfigOptions: []json.RawMessage{opt}}, nil)

	default:
		reply(nil, &acp.RPCError{Code: -32601, Message: "unknown method"})
	}
}

func newTestManager(t *testing.T, agents []setup.RuntimeAgent, onInput func(time.Time), onBusy func(bool)) (*acp.Manager, *acp.SessionStore) {
	t.Helper()
	return newTestManagerAt(t, t.TempDir(), agents, onInput, onBusy)
}

func newTestManagerAt(t *testing.T, dir string, agents []setup.RuntimeAgent, onInput func(time.Time), onBusy func(bool)) (*acp.Manager, *acp.SessionStore) {
	t.Helper()
	sessDir := filepath.Join(dir, "sessions")
	if err := os.MkdirAll(sessDir, 0o700); err != nil {
		t.Fatalf("mkdir sessions: %v", err)
	}
	root, err := confined.Open(sessDir)
	if err != nil {
		t.Fatalf("confined sessions: %v", err)
	}
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	mgr, err := acp.NewManager(t.Context(), acp.Config{
		Agents:       agents,
		DefaultAgent: agents[0].Name,
		WorkspaceDir: filepath.Join(dir, "workspace"),
		McpServers: []acp.McpServer{{
			Name:    "computer",
			Command: "/usr/bin/loftd",
			Args:    []string{"computer-mcp", "-gate", "http://127.0.0.1:8001"},
		}},
		Sessions: store,
		Clock:    clock.Real{},
		OnInput:  onInput,
		OnBusy:   onBusy,
	})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	t.Cleanup(func() {
		if err := mgr.Close(); err != nil {
			t.Errorf("close manager: %v", err)
		}
	})
	return mgr, store
}

func startWSServer(t *testing.T, mgr *acp.Manager) string {
	t.Helper()
	ln, err := addr.Listen(t.Context(), addr.Loopback(0))
	if err != nil {
		t.Fatalf("listen loopback: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	mux := http.NewServeMux()
	mux.HandleFunc("GET /acp/ws", mgr.ServeWS)
	srv := httpx.Server(mux)
	go func() {
		_ = srv.Serve(ln)
	}()
	t.Cleanup(func() { _ = srv.Close() })
	return "ws://" + ln.Addr().String() + "/acp/ws"
}

func dialWS(t *testing.T, wsURL string) *websocket.Conn {
	t.Helper()
	c, _, err := websocket.Dial(t.Context(), wsURL, &websocket.DialOptions{
		HTTPClient: httpx.Client(5 * time.Second),
	})
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

type wsMsg map[string]any

func readWS(t *testing.T, c *websocket.Conn) wsMsg {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	_, data, err := c.Read(ctx)
	if err != nil {
		t.Fatalf("read ws: %v", err)
	}
	var m wsMsg
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("unmarshal ws %s: %v", data, err)
	}
	return m
}

func writeWS(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal ws: %v", err)
	}
	if err := c.Write(t.Context(), websocket.MessageText, data); err != nil {
		t.Fatalf("write ws: %v", err)
	}
}

func shortSockDir(t *testing.T) string {
	t.Helper()
	d, err := os.MkdirTemp("", "acp-")
	if err != nil {
		t.Fatalf("mkdtemp: %v", err)
	}
	if len(d) > 70 {
		_ = os.RemoveAll(d)
		d, err = os.MkdirTemp("/tmp", "acp-")
		if err != nil {
			t.Fatalf("mkdtemp /tmp: %v", err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(d) })
	return d
}

func TestInitializeCapabilitiesAndLazyStatus(t *testing.T) {
	dir := shortSockDir(t)
	sockGW := filepath.Join(dir, "gw.sock")
	sockUser := filepath.Join(dir, "user.sock")
	mockGW := startFakeAgent(t, sockGW, true)
	mockUser := startFakeAgent(t, sockUser, true)

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "gw", Label: "GW", SignIn: "gateway", Socket: sockGW},
		{Name: "usr", Label: "User", SignIn: "user", Socket: sockUser},
	}, nil, nil)

	st := mgr.Agents()
	if len(st) != 2 || !st[0].Ready || st[0].Connected || !st[1].Ready || st[1].Connected {
		t.Fatalf("unexpected initial status: %+v", st)
	}
	if mockGW.accepts.Load() != 0 || mockUser.accepts.Load() != 0 {
		t.Fatalf("Agents() dialed sockets prematurely")
	}

	if _, err := mgr.NewSession(t.Context(), "gw", ""); err != nil {
		t.Fatalf("new gw session: %v", err)
	}
	if mockGW.initParams == nil {
		t.Fatal("missing initialize params on gw")
	}
	if mockGW.initParams.ClientCapabilities.FS.ReadTextFile ||
		mockGW.initParams.ClientCapabilities.FS.WriteTextFile ||
		mockGW.initParams.ClientCapabilities.Terminal ||
		mockGW.initParams.ClientCapabilities.Auth.Terminal {
		t.Fatalf("unexpected gw clientCapabilities: %+v", mockGW.initParams.ClientCapabilities)
	}
	if mockGW.newParams == nil || len(mockGW.newParams.McpServers) != 1 || mockGW.newParams.McpServers[0].Name != "computer" {
		t.Fatalf("unexpected mcpServers: %+v", mockGW.newParams)
	}

	if _, err := mgr.NewSession(t.Context(), "usr", ""); err != nil {
		t.Fatalf("new usr session: %v", err)
	}
	if mockUser.initParams == nil || !mockUser.initParams.ClientCapabilities.Auth.Terminal {
		t.Fatalf("expected user agent auth.terminal true: %+v", mockUser.initParams)
	}
}

func TestWSLifecycleBusyReplayAndOnInput(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)

	gate := make(chan struct{})
	inTurn := make(chan struct{})
	mock.promptHook = func(send func(any), _ func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		send(map[string]any{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]any{"type": "text", "text": "working"},
		})
		close(inTurn)
		<-gate
		send(map[string]any{
			"sessionUpdate": "usage_update",
			"used":          42,
			"size":          1000,
		})
		return acp.PromptResult{StopReason: "end_turn"}, nil
	}

	var inputCount atomic.Int32
	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock},
	}, func(time.Time) {
		inputCount.Add(1)
	}, nil)
	wsURL := startWSServer(t, mgr)

	c1 := dialWS(t, wsURL)
	if m := readWS(t, c1); m["type"] != "agents" {
		t.Fatalf("expected agents frame, got %+v", m)
	}
	writeWS(t, c1, map[string]any{"type": "sessions.list"})
	if m := readWS(t, c1); m["type"] != "sessions" {
		t.Fatalf("expected sessions frame, got %+v", m)
	}
	if inputCount.Load() != 0 {
		t.Fatalf("sessions.list should not trigger OnInput, got %d", inputCount.Load())
	}

	writeWS(t, c1, map[string]any{"type": "session.new"})
	sessMsg := readWS(t, c1)
	if sessMsg["type"] != "session" {
		t.Fatalf("expected session frame, got %+v", sessMsg)
	}
	sessObj := sessMsg["session"].(map[string]any)
	sid := sessObj["id"].(string)
	if inputCount.Load() != 1 {
		t.Fatalf("expected OnInput=1 after session.new, got %d", inputCount.Load())
	}

	writeWS(t, c1, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": []map[string]any{{"type": "text", "text": "hello world"}},
	})
	<-inTurn
	if !mgr.Busy() {
		t.Fatal("expected manager Busy() during in-flight turn")
	}
	if inputCount.Load() != 2 {
		t.Fatalf("expected OnInput=2 after prompt, got %d", inputCount.Load())
	}
	close(gate)

	var seenFinished bool
	for range 10 {
		m := readWS(t, c1)
		if m["type"] == "turn" && m["status"] == "finished" {
			seenFinished = true
			break
		}
	}
	if !seenFinished {
		t.Fatal("did not receive turn finished")
	}
	if mgr.Busy() {
		t.Fatal("expected manager not busy after turn end")
	}

	c2 := dialWS(t, wsURL)
	_ = readWS(t, c2)
	beforeInput := inputCount.Load()
	loadsBefore := mock.loadCount.Load()
	writeWS(t, c2, map[string]any{"type": "session.attach", "id": sid})
	if m := readWS(t, c2); m["type"] != "session" || m["id"] != sid {
		t.Fatalf("expected session on attach, got %+v", m)
	}
	var updates []string
	var turns []string
	for range 6 {
		u := readWS(t, c2)
		if u["type"] == "replay.done" {
			break
		}
		if u["replay"] != true {
			t.Fatalf("expected replay marker, got %+v", u)
		}
		if u["type"] == "turn" {
			turns = append(turns, u["status"].(string))
			continue
		}
		if u["type"] != "update" {
			t.Fatalf("expected update replay, got %+v", u)
		}
		upd := u["update"].(map[string]any)
		updates = append(updates, upd["sessionUpdate"].(string))
	}
	expected := []string{"user_message_chunk", "agent_message_chunk", "usage_update"}
	if !slices.Equal(updates, expected) {
		t.Fatalf("unexpected replay sequence %v, want %v", updates, expected)
	}
	if !slices.Equal(turns, []string{"started", "finished"}) {
		t.Fatalf("unexpected replay turn boundaries %v", turns)
	}
	if inputCount.Load() != beforeInput {
		t.Fatal("session.attach should not trigger OnInput")
	}
	if mock.loadCount.Load() != loadsBefore {
		t.Fatal("session.attach should replay from JSONL without dialing session/load")
	}
}

func TestPermissionMultiTabAndDetachedHold(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)

	permStarted := make(chan struct{}, 2)
	var gotOutcome atomic.Value
	mock.promptHook = func(_ func(any), callClient func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		permStarted <- struct{}{}
		var out acp.RequestPermissionResult
		err := callClient("session/request_permission", acp.RequestPermissionParams{
			SessionID: "agent-s1",
			ToolCall:  json.RawMessage(`{"toolCallId":"tc1","title":"click","kind":"execute"}`),
			Options: []acp.PermissionOption{
				{OptionID: "allow", Name: "Allow", Kind: "allow_once"},
				{OptionID: "deny", Name: "Deny", Kind: "reject_once"},
			},
		}, &out)
		gotOutcome.Store(out.Outcome)
		return acp.PromptResult{StopReason: "end_turn"}, err
	}

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock},
	}, nil, nil)
	wsURL := startWSServer(t, mgr)

	c1 := dialWS(t, wsURL)
	_ = readWS(t, c1)
	writeWS(t, c1, map[string]any{"type": "session.new"})
	sid := readWS(t, c1)["session"].(map[string]any)["id"].(string)

	c2 := dialWS(t, wsURL)
	_ = readWS(t, c2)
	writeWS(t, c2, map[string]any{"type": "session.attach", "id": sid})
	_ = readWS(t, c2)

	writeWS(t, c1, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": []map[string]any{{"type": "text", "text": "click button"}},
	})
	<-permStarted

	readUntilPerm := func(c *websocket.Conn) string {
		for range 15 {
			m := readWS(t, c)
			if m["type"] == "permission" && m["replay"] != true {
				return m["requestId"].(string)
			}
		}
		t.Fatal("did not see permission message")
		return ""
	}
	req1 := readUntilPerm(c1)
	req2 := readUntilPerm(c2)
	if req1 != req2 {
		t.Fatalf("different requestIds across tabs: %s vs %s", req1, req2)
	}

	writeWS(t, c2, map[string]any{"type": "permission", "id": sid, "requestId": req1, "optionId": "allow"})
	for range 5 {
		m := readWS(t, c2)
		if m["type"] == "turn" && m["status"] == "finished" && m["replay"] != true {
			break
		}
	}
	if out := gotOutcome.Load().(acp.PermissionOutcome); out.OptionID != "allow" {
		t.Fatalf("expected allow outcome, got %+v", out)
	}

	_ = c1.CloseNow()
	_ = c2.CloseNow()

	if err := mgr.StartPrompt(sid, []json.RawMessage{json.RawMessage(`{"type":"text","text":"detached"}`)}); err != nil {
		t.Fatalf("start detached prompt: %v", err)
	}
	<-permStarted

	c3 := dialWS(t, wsURL)
	_ = readWS(t, c3)
	writeWS(t, c3, map[string]any{"type": "session.attach", "id": sid})
	req3 := readUntilPerm(c3)
	writeWS(t, c3, map[string]any{"type": "permission", "id": sid, "requestId": req3, "optionId": "deny"})
	for range 5 {
		m := readWS(t, c3)
		if m["type"] == "turn" && m["status"] == "finished" && m["replay"] != true {
			break
		}
	}
	if out := gotOutcome.Load().(acp.PermissionOutcome); out.OptionID != "deny" {
		t.Fatalf("expected deny outcome after reattach, got %+v", out)
	}
}

func TestSessionSummaryListsPendingPermissionUntilAnswered(t *testing.T) {
	sock := filepath.Join(shortSockDir(t), "agent.sock")
	mock := startFakeAgent(t, sock, true)

	permStarted := make(chan struct{}, 1)
	mock.promptHook = func(_ func(any), callClient func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		permStarted <- struct{}{}
		var out acp.RequestPermissionResult
		err := callClient("session/request_permission", acp.RequestPermissionParams{
			SessionID: "agent-s1",
			ToolCall:  json.RawMessage(`{"toolCallId":"tc1","title":"Save q3.md","kind":"edit"}`),
			Options: []acp.PermissionOption{
				{OptionID: "allow", Name: "Allow", Kind: "allow_once"},
				{OptionID: "deny", Name: "Deny", Kind: "reject_once"},
			},
		}, &out)
		return acp.PromptResult{StopReason: "end_turn"}, err
	}

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{
		{Name: "loft-agent", Label: "Loft", SignIn: "gateway", Socket: sock},
	}, nil, nil)
	wsURL := startWSServer(t, mgr)

	c1 := dialWS(t, wsURL)
	_ = readWS(t, c1)
	writeWS(t, c1, map[string]any{"type": "session.new"})
	sid := readWS(t, c1)["session"].(map[string]any)["id"].(string)

	writeWS(t, c1, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": []map[string]any{{"type": "text", "text": "save the report"}},
	})
	<-permStarted
	var requestID string
	for range 10 {
		if m := readWS(t, c1); m["type"] == "permission" {
			requestID = m["requestId"].(string)
			break
		}
	}
	if requestID == "" {
		t.Fatal("did not receive the permission frame")
	}

	listed := func() map[string]any {
		c := dialWS(t, wsURL)
		_ = readWS(t, c)
		writeWS(t, c, map[string]any{"type": "sessions.list"})
		frame := readWS(t, c)
		if frame["type"] != "sessions" {
			t.Fatalf("expected sessions frame, got %+v", frame)
		}
		for _, raw := range frame["sessions"].([]any) {
			session := raw.(map[string]any)
			if session["id"] == sid {
				return session
			}
		}
		t.Fatalf("session %s is not listed in %+v", sid, frame)
		return nil
	}

	pending, ok := listed()["pendingPermission"].(map[string]any)
	if !ok {
		t.Fatal("sessions.list did not carry the outstanding permission")
	}
	if pending["requestId"] != requestID || pending["title"] != "Save q3.md" {
		t.Fatalf("unexpected pending permission %+v, want requestId %s and title %q", pending, requestID, "Save q3.md")
	}

	writeWS(t, c1, map[string]any{"type": "permission", "id": sid, "requestId": requestID, "optionId": "allow"})
	for range 10 {
		if m := readWS(t, c1); m["type"] == "turn" && m["status"] == "finished" {
			break
		}
	}

	after := listed()
	if pending, ok := after["pendingPermission"]; ok {
		t.Fatalf("answered permission is still listed: %+v", pending)
	}
	if after["busy"] != false {
		t.Fatalf("expected an idle session after the turn, got %+v", after)
	}
}

func TestCancelConfigAuthAndReconnectLoad(t *testing.T) {
	dir := shortSockDir(t)
	sock := filepath.Join(dir, "agent.sock")
	mock := startFakeAgent(t, sock, true)

	mgr, store := newTestManager(t, []setup.RuntimeAgent{
		{Name: "gw", Label: "GW", SignIn: "gateway", Socket: sock},
		{Name: "usr", Label: "Usr", SignIn: "user", Socket: sock},
	}, nil, nil)

	snap, err := mgr.NewSession(t.Context(), "usr", "my chat")
	if err != nil {
		t.Fatalf("new session: %v", err)
	}
	sid := snap.Meta.ID

	opts, err := mgr.SetConfigOption(t.Context(), sid, "model", "gpt-5")
	if err != nil {
		t.Fatalf("set config: %v", err)
	}
	if len(opts) != 1 || len(mock.setConfig) != 1 || mock.setConfig[0].Value != "gpt-5" {
		t.Fatalf("unexpected setConfig: %+v", mock.setConfig)
	}

	if _, err := mgr.Authenticate(t.Context(), "gw", "oauth"); err == nil {
		t.Fatal("expected error authenticating gateway agent")
	}
	method, err := mgr.Authenticate(t.Context(), "usr", "")
	if err != nil || method != "oauth" || mock.authSeen != "oauth" {
		t.Fatalf("unexpected authenticate result method=%s seen=%s err=%v", method, mock.authSeen, err)
	}

	wsURL := startWSServer(t, mgr)
	c := dialWS(t, wsURL)
	_ = readWS(t, c)
	writeWS(t, c, map[string]any{"type": "session.attach", "id": sid})
	sessSnap := readWS(t, c)
	if len(sessSnap["configOptions"].([]any)) != 1 {
		t.Fatalf("expected configOptions on attach, got %+v", sessSnap)
	}

	writeWS(t, c, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": "turn 1",
	})
	for range 6 {
		m := readWS(t, c)
		if m["type"] == "turn" && m["status"] == "finished" {
			break
		}
	}

	mock.dropConnections()
	deadline := time.Now().Add(3 * time.Second)
	for mgr.Agents()[1].Connected {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for disconnected state after dropConnections")
		}
		runtime.Gosched()
	}
	if err := mock.relisten(); err != nil {
		t.Fatalf("relisten: %v", err)
	}

	writeWS(t, c, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": []map[string]any{{"type": "text", "text": "turn 2"}},
	})
	for range 8 {
		m := readWS(t, c)
		if m["type"] == "turn" && m["status"] == "error" {
			t.Fatalf("unexpected turn error on reconnect: %+v", m)
		}
		if m["type"] == "turn" && m["status"] == "finished" {
			break
		}
	}

	if mock.loadCount.Load() != 1 {
		t.Fatalf("expected 1 session/load after reconnect, got %d", mock.loadCount.Load())
	}
	sl, err := store.Read(sid)
	if err != nil {
		t.Fatalf("read store: %v", err)
	}
	if len(sl.Updates) != 4 {
		t.Fatalf("expected 4 updates (2*user + 2*agent without duplicate load replay), got %d", len(sl.Updates))
	}

	cancelGate := make(chan struct{})
	var cancelOnce sync.Once
	mock.mu.Lock()
	mock.promptHook = func(_ func(any), _ func(string, any, any) error, _ acp.PromptParams) (acp.PromptResult, error) {
		<-cancelGate
		return acp.PromptResult{StopReason: "cancelled"}, nil
	}
	mock.cancelHook = func() {
		cancelOnce.Do(func() { close(cancelGate) })
	}
	mock.mu.Unlock()

	writeWS(t, c, map[string]any{
		"type":    "prompt",
		"id":      sid,
		"content": "turn 3",
	})
	for {
		m := readWS(t, c)
		if m["type"] == "turn" && m["status"] == "started" {
			break
		}
	}
	writeWS(t, c, map[string]any{"type": "cancel", "id": sid})
	var cancelled bool
	for range 5 {
		m := readWS(t, c)
		if m["type"] == "turn" && m["status"] == "cancelled" {
			cancelled = true
			break
		}
	}
	if !cancelled || mock.cancelSeen.Load() == 0 {
		t.Fatalf("expected cancel to propagate, cancelled=%v cancelSeen=%d", cancelled, mock.cancelSeen.Load())
	}
}
