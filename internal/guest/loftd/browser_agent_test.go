//go:build browser

package loftd_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/addr"
)

const browserReport = "browser-report.md"
const browserReportText = "# Browser report\n\nThe approved report is ready.\n"

type browserRPC struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
}

type browserSession struct {
	id         string
	model      string
	mode       string
	turn       json.RawMessage
	permission string
	tool       string
	question   string
	working    bool
	always     bool
	retried    bool
}

func (s *browserSession) config() []map[string]any {
	return []map[string]any{
		{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": s.model,
			"options": []map[string]string{{"value": "balanced", "name": "Balanced"}, {"value": "fast", "name": "Fast"}, {"value": "deep", "name": "Deep thinking"}}},
		{"id": "mode", "name": "Approval", "category": "mode", "type": "select", "currentValue": s.mode,
			"options": []map[string]string{{"value": "ask", "name": "Ask first"}, {"value": "auto", "name": "Automatic"}}},
	}
}

type browserAgent struct {
	workspace string
	resume    chan struct{}
}

func startBrowserAgent(t *testing.T, socket, workspace string) *browserAgent {
	t.Helper()
	ln, err := addr.ListenUnix(t.Context(), socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	agent := &browserAgent{workspace: workspace, resume: make(chan struct{}, 1)}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go agent.serve(t.Context(), conn)
		}
	}()
	return agent
}

func readBrowserRPC(ctx context.Context, conn net.Conn, messages chan<- browserRPC) {
	defer close(messages)
	decoder := json.NewDecoder(conn)
	for {
		var msg browserRPC
		if err := decoder.Decode(&msg); err != nil {
			return
		}
		select {
		case messages <- msg:
		case <-ctx.Done():
			return
		}
	}
}

type browserWire struct {
	encoder   *json.Encoder
	workspace string
	next      int
	sessions  map[string]*browserSession
}

func (a *browserAgent) serve(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	messages := make(chan browserRPC)
	go readBrowserRPC(ctx, conn, messages)
	wire := &browserWire{encoder: json.NewEncoder(conn), workspace: a.workspace, sessions: map[string]*browserSession{}}
	for {
		select {
		case msg, ok := <-messages:
			if !ok {
				return
			}
			if err := wire.handle(msg); err != nil {
				return
			}
		case <-a.resume:
			for _, session := range wire.sessions {
				if session.working {
					if err := wire.text(session, " complete."); err != nil {
						return
					}
					if err := wire.finish(session, "end_turn"); err != nil {
						return
					}
				}
			}
		case <-ctx.Done():
			return
		}
	}
}

func (w *browserWire) id(prefix string) string {
	w.next++
	return fmt.Sprintf("%s-%d", prefix, w.next)
}

func (w *browserWire) reply(id json.RawMessage, result any) error {
	return w.encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func (w *browserWire) fail(id json.RawMessage, message string) error {
	return w.encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "error": acp.RPCError{Code: -32000, Message: message}})
}

func (w *browserWire) update(s *browserSession, update any) error {
	return w.encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": s.id, "update": update}})
}

func (w *browserWire) text(s *browserSession, text string) error {
	return w.update(s, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": text}})
}

func (w *browserWire) finish(s *browserSession, reason string) error {
	id := s.turn
	s.turn, s.permission, s.working = nil, "", false
	return w.reply(id, acp.PromptResult{StopReason: reason})
}

func (w *browserWire) session(id string) *browserSession {
	if s := w.sessions[id]; s != nil {
		return s
	}
	s := &browserSession{id: id, model: "balanced", mode: "ask"}
	w.sessions[id] = s
	return s
}

func (w *browserWire) handle(msg browserRPC) error {
	var params struct {
		SessionID string            `json:"sessionId"`
		ConfigID  string            `json:"configId"`
		Value     string            `json:"value"`
		Prompt    []json.RawMessage `json:"prompt"`
	}
	if len(msg.Params) > 0 {
		if err := json.Unmarshal(msg.Params, &params); err != nil {
			return err
		}
	}
	switch msg.Method {
	case "initialize":
		return w.reply(msg.ID, acp.InitializeResult{ProtocolVersion: acp.ProtocolVersion, AgentCapabilities: acp.AgentCapabilities{LoadSession: true}})
	case "session/new":
		s := w.session(w.id("session"))
		return w.reply(msg.ID, map[string]any{"sessionId": s.id, "configOptions": s.config()})
	case "session/load":
		return w.reply(msg.ID, map[string]any{"configOptions": w.session(params.SessionID).config()})
	case "session/set_config_option":
		s := w.session(params.SessionID)
		switch params.ConfigID {
		case "model":
			s.model = params.Value
		case "mode":
			s.mode = params.Value
		default:
			return w.fail(msg.ID, "unknown fixture configuration")
		}
		return w.reply(msg.ID, map[string]any{"configOptions": s.config()})
	case "session/prompt":
		return w.prompt(w.session(params.SessionID), msg.ID, params.Prompt)
	case "session/cancel":
		if s := w.sessions[params.SessionID]; s != nil && len(s.turn) > 0 {
			return w.finish(s, "cancelled")
		}
		return nil
	case "":
		for _, s := range w.sessions {
			if s.permission != "" && string(msg.ID) == s.permission {
				var result acp.RequestPermissionResult
				if err := json.Unmarshal(msg.Result, &result); err != nil {
					return err
				}
				s.permission = ""
				if result.Outcome.Outcome == "cancelled" {
					return w.finish(s, "cancelled")
				}
				s.always = s.always || result.Outcome.OptionID == "always"
				return w.writeReport(s, strings.HasPrefix(result.Outcome.OptionID, "allow") || s.always)
			}
		}
		return nil
	default:
		return w.fail(msg.ID, "unknown fixture RPC "+msg.Method)
	}
}

func browserPrompt(blocks []json.RawMessage) (string, error) {
	var parts []string
	for _, block := range blocks {
		var content struct {
			Type string `json:"type"`
			Text string `json:"text"`
			Name string `json:"name"`
		}
		if err := json.Unmarshal(block, &content); err != nil {
			return "", err
		}
		switch content.Type {
		case "text":
			parts = append(parts, content.Text)
		case "resource_link":
			parts = append(parts, "attached "+content.Name)
		}
	}
	return strings.Join(parts, " "), nil
}

func (w *browserWire) prompt(s *browserSession, id json.RawMessage, blocks []json.RawMessage) error {
	prompt, err := browserPrompt(blocks)
	if err != nil {
		return err
	}
	s.turn = id
	if s.question != "" {
		if err := w.update(s, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": s.question, "status": "completed"}); err != nil {
			return err
		}
		s.question = ""
		if err := w.text(s, "Fixture received your answer: "+prompt); err != nil {
			return err
		}
		return w.finish(s, "end_turn")
	}
	switch {
	case strings.HasPrefix(prompt, "Create report"):
		return w.requestReport(s)
	case prompt == "Hold this turn":
		s.working = true
		if err := w.update(s, map[string]any{"sessionUpdate": "plan", "entries": []map[string]string{
			{"content": "Prepare material", "priority": "high", "status": "completed"},
			{"content": "Review material", "priority": "high", "status": "in_progress"},
		}}); err != nil {
			return err
		}
		return w.text(s, "Fixture is working")
	case prompt == "Fail this turn":
		if err := w.update(s, map[string]any{"sessionUpdate": "tool_call", "toolCallId": w.id("read"), "title": "Read notes.md", "kind": "read", "status": "completed"}); err != nil {
			return err
		}
		if err := w.text(s, "Fixture partial reply."); err != nil {
			return err
		}
		s.turn = nil
		return w.fail(id, "Fixture provider unavailable")
	case prompt == "Retry this turn" && !s.retried:
		s.retried = true
		s.turn = nil
		return w.fail(id, "Fixture provider unavailable")
	case prompt == "Ask me first":
		return w.askQuestion(s)
	case prompt == "Show a summary":
		if err := w.text(s, "## Fixture summary\n\n**Revenue:** 42\n\n- North: 42\n- South: 21\n\nRead `notes.md` for details."); err != nil {
			return err
		}
	default:
		if err := w.text(s, "Fixture reply: "); err != nil {
			return err
		}
		if err := w.text(s, prompt); err != nil {
			return err
		}
	}
	return w.finish(s, "end_turn")
}

func (w *browserWire) requestReport(s *browserSession) error {
	s.tool = w.id("edit")
	tool := map[string]any{
		"toolCallId": s.tool, "title": "Save " + browserReport, "kind": "edit", "status": "pending",
		"locations": []map[string]string{{"path": browserReport}},
		"content":   []map[string]any{{"type": "diff", "path": browserReport, "oldText": nil, "newText": browserReportText}},
	}
	update := map[string]any{"sessionUpdate": "tool_call"}
	for key, value := range tool {
		update[key] = value
	}
	if err := w.update(s, update); err != nil {
		return err
	}
	if s.mode == "auto" || s.always {
		return w.writeReport(s, true)
	}
	id := w.id("permission")
	s.permission = fmt.Sprintf("%q", id)
	return w.encoder.Encode(map[string]any{
		"jsonrpc": "2.0", "id": id, "method": "session/request_permission",
		"params": map[string]any{"sessionId": s.id, "toolCall": tool, "options": []acp.PermissionOption{
			{OptionID: "allow", Name: "Allow", Kind: "allow_once"},
			{OptionID: "always", Name: "Always allow", Kind: "allow_always"},
			{OptionID: "reject", Name: "Don't allow", Kind: "reject_once"},
		}},
	})
}

func (w *browserWire) writeReport(s *browserSession, allowed bool) error {
	status, reply := "failed", "Fixture did not write the report."
	if allowed {
		if err := os.WriteFile(filepath.Join(w.workspace, browserReport), []byte(browserReportText), 0o600); err != nil {
			return err
		}
		status, reply = "completed", "Fixture saved the report."
	}
	if err := w.update(s, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": s.tool, "status": status}); err != nil {
		return err
	}
	if err := w.text(s, reply); err != nil {
		return err
	}
	return w.finish(s, "end_turn")
}

func (w *browserWire) askQuestion(s *browserSession) error {
	s.question = w.id("question")
	card := json.RawMessage(`{"kind":"question","data":{"id":"fixture-question","header":"Report setup","questions":[{"id":"region","prompt":"Which region should I summarize?","options":[{"label":"North","recommended":true},{"label":"South"}],"allowFreeText":true},{"id":"format","prompt":"What format should I use?","options":[{"label":"Table"},{"label":"Bullets"}],"allowFreeText":true}]}}`)
	if err := w.update(s, map[string]any{
		"sessionUpdate": "tool_call", "toolCallId": s.question, "title": "Choosing report options", "kind": "other", "status": "pending",
		"_meta": map[string]any{"loftbox/card": card},
	}); err != nil {
		return err
	}
	return w.finish(s, "end_turn")
}
