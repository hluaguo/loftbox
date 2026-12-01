package acp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type wsClientMsg struct {
	Type      string             `json:"type"`
	ID        string             `json:"id,omitempty"`
	SessionID string             `json:"sessionId,omitempty"`
	Agent     string             `json:"agent,omitempty"`
	Title     string             `json:"title,omitempty"`
	Content   json.RawMessage    `json:"content,omitempty"`
	Prompt    []json.RawMessage  `json:"prompt,omitempty"`
	RequestID string             `json:"requestId,omitempty"`
	OptionID  string             `json:"optionId,omitempty"`
	Outcome   *PermissionOutcome `json:"outcome,omitempty"`
	ConfigID  string             `json:"configId,omitempty"`
	Value     string             `json:"value,omitempty"`
	MethodID  string             `json:"methodId,omitempty"`
	Action    string             `json:"action,omitempty"`
	Key       string             `json:"key,omitempty"`
}

func (m wsClientMsg) targetID() string {
	if m.ID != "" {
		return m.ID
	}
	return m.SessionID
}

func parsePromptBlocks(content json.RawMessage, legacy []json.RawMessage) ([]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(content)
	if len(trimmed) > 0 {
		switch trimmed[0] {
		case '[':
			var blocks []json.RawMessage
			if err := json.Unmarshal(trimmed, &blocks); err != nil {
				return nil, errors.New("invalid prompt content array")
			}
			return blocks, nil
		case '"':
			var text string
			if err := json.Unmarshal(trimmed, &text); err != nil {
				return nil, errors.New("invalid prompt content string")
			}
			b, err := json.Marshal(map[string]string{"type": "text", "text": text})
			if err != nil {
				return nil, err
			}
			return []json.RawMessage{b}, nil
		default:
			return nil, errors.New("invalid prompt content")
		}
	}
	return legacy, nil
}

type wsServerMsg struct {
	Type          string             `json:"type"`
	ID            string             `json:"id,omitempty"`
	DefaultAgent  string             `json:"defaultAgent,omitempty"`
	Agents        []AgentStatus      `json:"agents,omitempty"`
	Sessions      *[]SessionSummary  `json:"sessions,omitempty"`
	Session       *SessionMeta       `json:"session,omitempty"`
	Summary       *SessionSummary    `json:"summary,omitempty"`
	Pending       *PendingPermission `json:"pendingPermission,omitempty"`
	ConfigOptions []json.RawMessage  `json:"configOptions,omitempty"`
	Modes         json.RawMessage    `json:"modes,omitempty"`
	Models        json.RawMessage    `json:"models,omitempty"`
	Busy          *bool              `json:"busy,omitempty"`
	Update        json.RawMessage    `json:"update,omitempty"`
	RequestID     string             `json:"requestId,omitempty"`
	Operation     string             `json:"operation,omitempty"`
	ConfigID      string             `json:"configId,omitempty"`
	ToolCall      json.RawMessage    `json:"toolCall,omitempty"`
	Options       []PermissionOption `json:"options,omitempty"`
	Outcome       *PermissionOutcome `json:"outcome,omitempty"`
	Status        string             `json:"status,omitempty"`
	StopReason    string             `json:"stopReason,omitempty"`
	Error         string             `json:"error,omitempty"`
	Message       string             `json:"message,omitempty"`
	Agent         string             `json:"agent,omitempty"`
	MethodID      string             `json:"methodId,omitempty"`
	OK            *bool              `json:"ok,omitempty"`
	URL           string             `json:"url,omitempty"`
	Accepted      bool               `json:"accepted,omitempty"`
	Code          string             `json:"code,omitempty"`
	Replay        bool               `json:"replay,omitempty"`
	At            string             `json:"at,omitempty"`
}

const (
	maxQueuedMessages = 2048
	maxQueuedBytes    = 8 << 20
	maxWSMessage      = 1 << 20
)

type wsSubscriber struct {
	attachedSession string
	mu              sync.Mutex
	queue           []wsServerMsg
	queued          int
	notify          chan struct{}
	closeOnce       sync.Once
	closed          chan struct{}
}

func newSubscriber() *wsSubscriber {
	return &wsSubscriber{
		notify: make(chan struct{}, 1),
		closed: make(chan struct{}),
	}
}

func (m wsServerMsg) sizeBytes() int {
	n := 128 + len(m.ID) + len(m.Message) + len(m.Error) + len(m.URL) + len(m.Code) + len(m.At) + len(m.Operation) + len(m.ConfigID) + len(m.RequestID)
	n += len(m.Status) + len(m.StopReason) + len(m.Update) + len(m.ToolCall) + len(m.Modes) + len(m.Models)
	for _, block := range m.ConfigOptions {
		n += len(block)
	}
	if m.Sessions != nil {
		for _, session := range *m.Sessions {
			n += 96 + len(session.ID) + len(session.Agent) + len(session.Title)
			if session.PendingPermission != nil {
				n += 48 + len(session.PendingPermission.RequestID) + len(session.PendingPermission.Title)
			}
		}
	}
	for _, option := range m.Options {
		n += 48 + len(option.OptionID) + len(option.Name) + len(option.Kind)
	}
	for _, agent := range m.Agents {
		n += 96 + len(agent.Name) + len(agent.Label) + len(agent.SignIn)
		if account := agent.ProviderAccount; account != nil {
			n += account.estimatedBytes()
		}
		for _, method := range agent.AuthMethods {
			n += 64 + len(method.ID) + len(method.Name) + len(method.Description) + len(method.Type)
		}
	}
	if m.Session != nil {
		n += 128 + len(m.Session.ID) + len(m.Session.Agent) + len(m.Session.Title)
	}
	if m.Summary != nil {
		n += 96 + len(m.Summary.ID) + len(m.Summary.Agent) + len(m.Summary.Title)
		if m.Summary.PendingPermission != nil {
			n += len(m.Summary.PendingPermission.RequestID) + len(m.Summary.PendingPermission.Title)
		}
	}
	if m.Outcome != nil {
		n += len(m.Outcome.Outcome) + len(m.Outcome.OptionID)
	}
	if m.Pending != nil {
		n += 48 + len(m.Pending.RequestID) + len(m.Pending.Title)
	}
	return n
}

func (s *wsSubscriber) enqueue(msg wsServerMsg) {
	size := msg.sizeBytes()
	s.mu.Lock()
	select {
	case <-s.closed:
		s.mu.Unlock()
		return
	default:
	}
	if len(s.queue) >= maxQueuedMessages || s.queued+size > maxQueuedBytes {
		s.mu.Unlock()
		s.close()
		return
	}
	s.queue = append(s.queue, msg)
	s.queued += size
	s.mu.Unlock()
	select {
	case s.notify <- struct{}{}:
	default:
	}
}

func (s *wsSubscriber) popAll() []wsServerMsg {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.queue) == 0 {
		return nil
	}
	msgs := s.queue
	s.queue = nil
	s.queued = 0
	return msgs
}

func (s *wsSubscriber) close() {
	s.closeOnce.Do(func() {
		close(s.closed)
	})
}

func (m *Manager) ServeWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxWSMessage)
	defer conn.CloseNow()

	sub := newSubscriber()
	sub.enqueue(wsServerMsg{
		Type:         "agents",
		DefaultAgent: m.cfg.DefaultAgent,
		Agents:       m.Agents(),
	})
	m.mu.Lock()
	m.clients[sub] = struct{}{}
	for _, msg := range m.pendingElicitationsLocked() {
		sub.enqueue(msg)
	}
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.clients, sub)
		m.unsubscribeAllLocked(sub)
		m.mu.Unlock()
		sub.close()
	}()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	var writeWG sync.WaitGroup
	writeWG.Add(1)
	go func() {
		defer writeWG.Done()
		for {
			msgs := sub.popAll()
			for _, msg := range msgs {
				data, merr := json.Marshal(msg)
				if merr != nil {
					continue
				}
				if werr := conn.Write(ctx, websocket.MessageText, data); werr != nil {
					cancel()
					return
				}
			}
			select {
			case <-sub.notify:
			case <-ctx.Done():
				return
			case <-sub.closed:
				_ = conn.Close(websocket.StatusTryAgainLater, "too many queued messages; reattach the session")
				return
			}
		}
	}()

	for {
		typ, data, rerr := conn.Read(ctx)
		if rerr != nil {
			break
		}
		if typ != websocket.MessageText {
			continue
		}
		var req wsClientMsg
		if uerr := json.Unmarshal(data, &req); uerr != nil {
			sub.enqueue(wsServerMsg{Type: "error", Message: "invalid json"})
			continue
		}
		m.handleWSMessage(ctx, sub, req)
	}

	cancel()
	writeWG.Wait()
}

func (m *Manager) handleWSMessage(ctx context.Context, sub *wsSubscriber, req wsClientMsg) {
	sid := req.targetID()
	switch req.Type {
	case "sessions.list":
		m.mu.Lock()
		sessions, err := m.listSessionsLocked()
		if err != nil {
			sub.enqueue(requestError(req, err))
			m.mu.Unlock()
			return
		}
		sub.enqueue(wsServerMsg{Type: "sessions", Sessions: &sessions, RequestID: req.RequestID})
		m.mu.Unlock()
		m.refreshCatalogsAsync()

	case "session.new":
		m.touchInput()
		snap, err := m.NewSession(ctx, req.Agent, req.Title)
		if err != nil {
			sub.enqueue(requestError(req, err))
			return
		}
		m.mu.Lock()
		m.unsubscribeAllLocked(sub)
		if m.subscribers[snap.Meta.ID] == nil {
			m.subscribers[snap.Meta.ID] = make(map[*wsSubscriber]struct{})
		}
		m.subscribers[snap.Meta.ID][sub] = struct{}{}
		sub.attachedSession = snap.Meta.ID

		meta := snap.Meta
		sub.enqueue(wsServerMsg{
			Type:          "session",
			ID:            meta.ID,
			Session:       &meta,
			ConfigOptions: snap.ConfigOptions,
			Modes:         snap.Modes,
			Models:        snap.Models,
			Busy:          boolPtr(false),
			RequestID:     req.RequestID,
		})
		if ls := m.sessions[meta.ID]; ls != nil {
			summary := m.summaryLocked(ls)
			m.broadcastDetachedLocked(meta.ID, wsServerMsg{Type: "session.summary", ID: meta.ID, Summary: &summary})
		}
		m.mu.Unlock()

	case "session.attach":
		if err := m.adoptNative(ctx, sid); err != nil {
			sub.enqueue(requestError(req, err))
			return
		}
		m.mu.Lock()
		snap, err := m.attachSessionLocked(sid, sub)
		if err != nil {
			sub.enqueue(requestError(req, err))
			m.mu.Unlock()
			return
		}
		meta := snap.Meta
		sub.enqueue(wsServerMsg{
			Type:          "session",
			ID:            meta.ID,
			Session:       &meta,
			ConfigOptions: snap.ConfigOptions,
			Modes:         snap.Modes,
			Models:        snap.Models,
			Busy:          boolPtr(snap.Busy),
			Pending:       snap.Pending,
			RequestID:     req.RequestID,
			Replay:        true,
		})
		for _, event := range snap.Events {
			msg := wsServerMsg{Type: "update", ID: meta.ID, Update: event.Update, Replay: true}
			if !event.At.IsZero() {
				msg.At = event.At.Format(time.RFC3339Nano)
			}
			if event.Status != "" {
				msg.Type = "turn"
				msg.Status = event.Status
				msg.StopReason = event.StopReason
				msg.Error = event.Error
			} else if event.Permission != nil {
				msg.Type = "permission"
				msg.RequestID = event.Permission.RequestID
				msg.ToolCall = event.Permission.ToolCall
				msg.Options = event.Permission.Options
			} else if event.Outcome != nil {
				msg.Type = "permission.resolved"
				msg.RequestID = event.RequestID
				msg.Outcome = event.Outcome
			}
			sub.enqueue(msg)
		}
		for _, pp := range snap.PendingPerms {
			sub.enqueue(wsServerMsg{
				Type:      "permission",
				ID:        pp.ID,
				RequestID: pp.RequestID,
				ToolCall:  pp.ToolCall,
				Options:   pp.Options,
			})
		}
		sub.enqueue(wsServerMsg{Type: "replay.done", ID: meta.ID, RequestID: req.RequestID})
		m.mu.Unlock()

	case "prompt":
		m.touchInput()
		blocks, err := parsePromptBlocks(req.Content, req.Prompt)
		if err != nil {
			sub.enqueue(requestError(req, err))
			return
		}
		if err := m.startPrompt(sid, blocks, req.RequestID); err != nil {
			sub.enqueue(requestError(req, err))
		}

	case "cancel":
		m.touchInput()
		if err := m.Cancel(ctx, sid); err != nil {
			sub.enqueue(requestError(req, err))
		}

	case "permission":
		m.touchInput()
		outcome := PermissionOutcome{Outcome: "cancelled"}
		if req.Outcome != nil {
			outcome = *req.Outcome
		} else if req.OptionID != "" {
			outcome = PermissionOutcome{Outcome: "selected", OptionID: req.OptionID}
		}
		if err := m.ResolvePermission(sid, req.RequestID, outcome); err != nil {
			sub.enqueue(requestError(req, err))
		}

	case "config":
		m.touchInput()
		if opts, err := m.SetConfigOption(ctx, sid, req.ConfigID, req.Value); err != nil {
			sub.enqueue(requestError(req, err))
		} else {
			sub.enqueue(wsServerMsg{Type: "config.result", ID: sid, RequestID: req.RequestID, ConfigID: req.ConfigID, ConfigOptions: opts})
		}

	case "account.refresh", "account.logout", "account.cancel":
		m.touchInput()
		m.providerAccountAction(sub, req.Agent, req.Type)

	case "authenticate":
		m.touchInput()
		m.authenticateAsync(sub, req.Agent, req.MethodID)

	case "elicitation":
		m.touchInput()
		if err := m.ResolveElicitation(req.RequestID, req.Action); err != nil {
			sub.enqueue(requestError(req, err))
		}

	case "vault.create", "vault.unlock", "vault.reset":
		op, _ := vaultOp(req.Type)
		m.vaultAsync(sub, op, req.Agent, req.Key)

	default:
		sub.enqueue(wsServerMsg{Type: "error", Message: "unknown message type"})
	}
}

func requestError(req wsClientMsg, err error) wsServerMsg {
	msg := wsServerMsg{Type: "error", ID: req.targetID(), Agent: req.Agent, RequestID: req.RequestID, Operation: req.Type, ConfigID: req.ConfigID, Message: err.Error()}
	switch {
	case authRequired(err):
		msg.Code = "auth-required"
	case errors.Is(err, errVaultLocked):
		msg.Code = "vault-locked"
	}
	return msg
}
