package acp

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"loftbox/internal/shared/confined"
)

var (
	validSessionID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	errCorrupt     = errors.New("corrupt session log")
)

type SessionMeta struct {
	ID             string    `json:"id"`
	Agent          string    `json:"agent"`
	AgentSessionID string    `json:"agentSessionId"`
	Title          string    `json:"title"`
	Created        time.Time `json:"created"`
	Updated        time.Time `json:"updated"`
	Imported       bool      `json:"imported,omitempty"`
}

type SessionLog struct {
	Meta          SessionMeta
	Updates       []json.RawMessage
	Events        []SessionEvent
	ConfigOptions []json.RawMessage
	Modes         json.RawMessage
	Models        json.RawMessage
}

type SessionEvent struct {
	At         time.Time
	Update     json.RawMessage
	Status     string
	StopReason string
	Error      string
	Permission *PermissionPrompt
	RequestID  string
	Outcome    *PermissionOutcome
}

type storeLine struct {
	Type           string             `json:"type"`
	ID             string             `json:"id,omitempty"`
	Agent          string             `json:"agent,omitempty"`
	AgentSessionID string             `json:"agentSessionId,omitempty"`
	Title          string             `json:"title,omitempty"`
	Created        time.Time          `json:"created,omitempty"`
	Imported       bool               `json:"imported,omitempty"`
	At             time.Time          `json:"at,omitempty"`
	Update         json.RawMessage    `json:"update,omitempty"`
	ConfigOptions  []json.RawMessage  `json:"configOptions,omitempty"`
	Modes          json.RawMessage    `json:"modes,omitempty"`
	Models         json.RawMessage    `json:"models,omitempty"`
	StopReason     string             `json:"stopReason,omitempty"`
	Error          string             `json:"error,omitempty"`
	Status         string             `json:"status,omitempty"`
	Permission     *PermissionPrompt  `json:"permission,omitempty"`
	RequestID      string             `json:"requestId,omitempty"`
	Outcome        *PermissionOutcome `json:"outcome,omitempty"`
}

type cachedSummary struct {
	info os.FileInfo
	meta SessionMeta
}

type SessionStore struct {
	root      *confined.Root
	listMu    sync.Mutex
	summaries map[string]cachedSummary
}

func NewSessionStore(root *confined.Root) (*SessionStore, error) {
	if root == nil {
		return nil, errors.New("nil sessions root")
	}
	return &SessionStore{root: root}, nil
}

func validID(id string) bool {
	return validSessionID.MatchString(id)
}

func (s *SessionStore) Create(meta SessionMeta, configOptions []json.RawMessage, modes, models json.RawMessage) error {
	if !validID(meta.ID) {
		return fmt.Errorf("invalid session id %q", meta.ID)
	}
	tmp := meta.ID + ".jsonl.tmp"
	f, err := s.root.Create(tmp, 0o600)
	if err != nil {
		return fmt.Errorf("create session %s: %w", meta.ID, err)
	}
	line := sessionHeader(meta, configOptions, modes, models)
	werr := writeJSONLine(f, line)
	cerr := f.Close()
	if werr == nil && cerr != nil {
		werr = fmt.Errorf("create session %s: %w", meta.ID, cerr)
	}
	if werr != nil {
		_ = s.root.Remove(tmp)
		return werr
	}
	if err := s.root.Rename(tmp, meta.ID+".jsonl"); err != nil {
		_ = s.root.Remove(tmp)
		return fmt.Errorf("create session %s: %w", meta.ID, err)
	}
	return nil
}

func sessionHeader(meta SessionMeta, configOptions []json.RawMessage, modes, models json.RawMessage) storeLine {
	return storeLine{Type: "header", ID: meta.ID, Agent: meta.Agent, AgentSessionID: meta.AgentSessionID, Title: meta.Title, Created: meta.Created, At: meta.Updated, Imported: meta.Imported, ConfigOptions: configOptions, Modes: modes, Models: models}
}

func (s *SessionStore) AppendUpdate(id string, at time.Time, update json.RawMessage) error {
	return s.appendLine(id, storeLine{Type: "update", At: at, Update: update})
}

func (s *SessionStore) AppendTitle(id string, at time.Time, title string) error {
	return s.appendLine(id, storeLine{Type: "meta", At: at, Title: title})
}

func (s *SessionStore) AppendConfig(id string, at time.Time, configOptions []json.RawMessage, modes, models json.RawMessage) error {
	return s.appendLine(id, storeLine{
		Type:          "config",
		At:            at,
		ConfigOptions: configOptions,
		Modes:         modes,
		Models:        models,
	})
}

func (s *SessionStore) AppendTurn(id string, at time.Time, stopReason, turnErr string) error {
	return s.appendLine(id, storeLine{
		Type:       "turn",
		At:         at,
		StopReason: stopReason,
		Error:      turnErr,
	})
}

func (s *SessionStore) AppendTurnStarted(id string, at time.Time) error {
	return s.appendLine(id, storeLine{Type: "turn", At: at, Status: "started"})
}

func (s *SessionStore) AppendPermission(id string, at time.Time, prompt PermissionPrompt) error {
	return s.appendLine(id, storeLine{Type: "permission", At: at, Permission: &prompt})
}

func (s *SessionStore) AppendPermissionOutcome(id string, at time.Time, requestID string, outcome PermissionOutcome) error {
	return s.appendLine(id, storeLine{Type: "permission.resolved", At: at, RequestID: requestID, Outcome: &outcome})
}

func turnStatus(stopReason, turnErr string) string {
	if turnErr != "" {
		return "error"
	}
	if stopReason == "cancelled" {
		return "cancelled"
	}
	return "finished"
}

func (s *SessionStore) appendLine(id string, line storeLine) error {
	if !validID(id) {
		return fmt.Errorf("invalid session id %q", id)
	}
	f, err := s.root.OpenAppend(id+".jsonl", 0o600)
	if err != nil {
		return fmt.Errorf("open session %s: %w", id, err)
	}
	defer f.Close()
	return writeJSONLine(f, line)
}

func (s *SessionStore) Read(id string) (SessionLog, error) {
	if !validID(id) {
		return SessionLog{}, fmt.Errorf("invalid session id %q", id)
	}
	f, err := s.root.Open(id + ".jsonl")
	if err != nil {
		return SessionLog{}, fmt.Errorf("open session %s: %w", id, err)
	}
	defer f.Close()

	var log SessionLog
	reader := bufio.NewReaderSize(f, 64*1024)
	first := true
	for {
		raw, rerr := reader.ReadBytes('\n')
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) > 0 {
			var line storeLine
			if uerr := json.Unmarshal(trimmed, &line); uerr != nil {
				return SessionLog{}, fmt.Errorf("decode session %s: %w: %w", id, errCorrupt, uerr)
			}
			if first {
				if line.Type != "header" {
					return SessionLog{}, fmt.Errorf("session %s missing header: %w", id, errCorrupt)
				}
				log.Meta = SessionMeta{
					ID:             line.ID,
					Agent:          line.Agent,
					AgentSessionID: line.AgentSessionID,
					Title:          line.Title,
					Created:        line.Created,
					Updated:        line.Created,
					Imported:       line.Imported,
				}
				if line.At.After(log.Meta.Updated) {
					log.Meta.Updated = line.At
				}
				log.ConfigOptions = line.ConfigOptions
				log.Modes = line.Modes
				log.Models = line.Models
				first = false
			} else {
				if !line.At.IsZero() && line.At.After(log.Meta.Updated) {
					log.Meta.Updated = line.At
				}
				switch line.Type {
				case "update":
					if len(line.Update) > 0 {
						log.Updates = append(log.Updates, line.Update)
						log.Events = append(log.Events, SessionEvent{At: line.At, Update: line.Update})
						applyUpdateState(&log, line.Update)
					}
				case "turn":
					status := line.Status
					if status == "" {
						status = turnStatus(line.StopReason, line.Error)
					}
					log.Events = append(log.Events, SessionEvent{At: line.At, Status: status, StopReason: line.StopReason, Error: line.Error})
				case "permission":
					if line.Permission != nil {
						log.Events = append(log.Events, SessionEvent{At: line.At, Permission: line.Permission})
					}
				case "permission.resolved":
					if line.Outcome != nil {
						log.Events = append(log.Events, SessionEvent{At: line.At, RequestID: line.RequestID, Outcome: line.Outcome})
					}
				case "meta":
					if line.Title != "" {
						log.Meta.Title = line.Title
					}
				case "config":
					if line.ConfigOptions != nil {
						log.ConfigOptions = line.ConfigOptions
					}
					if len(line.Modes) > 0 {
						log.Modes = line.Modes
					}
					if len(line.Models) > 0 {
						log.Models = line.Models
					}
				}
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			return SessionLog{}, fmt.Errorf("read session %s: %w", id, rerr)
		}
	}
	if first {
		return SessionLog{}, fmt.Errorf("session %s is empty: %w", id, errCorrupt)
	}
	if log.Meta.ID == "" {
		log.Meta.ID = id
	}
	return log, nil
}

const (
	summaryLines = 4
	summaryTail  = 16 << 10
)

func (s *SessionStore) Summary(id string) (SessionMeta, error) {
	return s.summary(id, nil)
}

func (s *SessionStore) summary(id string, cache map[string]cachedSummary) (SessionMeta, error) {
	if !validID(id) {
		return SessionMeta{}, fmt.Errorf("invalid session id %q", id)
	}
	f, err := s.root.Open(id + ".jsonl")
	if err != nil {
		return SessionMeta{}, fmt.Errorf("open session %s: %w", id, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return SessionMeta{}, fmt.Errorf("stat session %s: %w", id, err)
	}
	// Check the opened file, including inode and change time. A replacement or
	// same-length edit may preserve the visible modification time.
	if old, ok := cache[id]; ok && sameSummaryFile(old.info, info) {
		return old.meta, nil
	}
	meta := SessionMeta{ID: id, Updated: info.ModTime()}
	reader := bufio.NewReaderSize(f, 4096)
	seen := false
	for range summaryLines {
		raw, rerr := reader.ReadBytes('\n')
		var line storeLine
		if trimmed := bytes.TrimSpace(raw); len(trimmed) > 0 && json.Unmarshal(trimmed, &line) == nil {
			switch {
			case !seen:
				if line.Type != "header" {
					return SessionMeta{}, fmt.Errorf("session %s missing header: %w", id, errCorrupt)
				}
				if line.ID != "" {
					meta.ID = line.ID
				}
				meta.Agent = line.Agent
				meta.AgentSessionID = line.AgentSessionID
				meta.Title = line.Title
				meta.Created = line.Created
				meta.Imported = line.Imported
				if line.Imported {
					meta.Updated = line.Created
				}
				if line.At.After(meta.Updated) {
					meta.Updated = line.At
				}
				seen = true
			case line.Type == "meta" && line.Title != "":
				meta.Title = line.Title
			}
		}
		if rerr != nil {
			break
		}
	}
	if !seen {
		return SessionMeta{}, fmt.Errorf("session %s is empty: %w", id, errCorrupt)
	}
	tailStart := info.Size() - summaryTail
	if tailStart < 0 {
		tailStart = 0
	}
	tail := make([]byte, info.Size()-tailStart)
	if _, rerr := f.ReadAt(tail, tailStart); rerr != nil && !errors.Is(rerr, io.EOF) {
		return SessionMeta{}, fmt.Errorf("read session tail %s: %w", id, rerr)
	}
	for _, raw := range bytes.Split(tail, []byte("\n")) {
		var line storeLine
		if trimmed := bytes.TrimSpace(raw); len(trimmed) > 0 && json.Unmarshal(trimmed, &line) == nil {
			if line.Type == "meta" && line.Title != "" {
				meta.Title = line.Title
			}
			if line.At.After(meta.Updated) {
				meta.Updated = line.At
			}
		}
	}
	if cache != nil {
		cache[id] = cachedSummary{info: info, meta: meta}
	}
	return meta, nil
}

func (s *SessionStore) List() ([]SessionMeta, error) {
	s.listMu.Lock()
	defer s.listMu.Unlock()
	ids, err := s.sessionIDs()
	if err != nil {
		return nil, err
	}
	next := make(map[string]cachedSummary, len(ids))
	out := make([]SessionMeta, 0, len(ids))
	for _, id := range ids {
		if prev, ok := s.summaries[id]; ok {
			next[id] = prev
		}
		meta, err := s.summary(id, next)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) || errors.Is(err, errCorrupt) {
				delete(next, id)
				continue
			}
			return nil, err
		}
		out = append(out, meta)
	}
	s.summaries = next
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Updated.Equal(out[j].Updated) {
			return out[i].Updated.After(out[j].Updated)
		}
		if !out[i].Created.Equal(out[j].Created) {
			return out[i].Created.After(out[j].Created)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func (s *SessionStore) sessionIDs() ([]string, error) {
	dir, err := s.root.Open(".")
	if err != nil {
		return nil, fmt.Errorf("open sessions directory: %w", err)
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	var ids []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".jsonl") {
			id := strings.TrimSuffix(entry.Name(), ".jsonl")
			if validID(id) {
				ids = append(ids, id)
			}
		}
	}
	return ids, nil
}

func writeJSONLine(w io.Writer, line storeLine) error {
	b, err := json.Marshal(line)
	if err != nil {
		return fmt.Errorf("marshal session line: %w", err)
	}
	b = append(b, '\n')
	for len(b) > 0 {
		n, werr := w.Write(b)
		if werr != nil {
			return fmt.Errorf("write session line: %w", werr)
		}
		b = b[n:]
	}
	return nil
}

func applyUpdateState(log *SessionLog, raw json.RawMessage) {
	var head struct {
		SessionUpdate string            `json:"sessionUpdate"`
		ConfigOptions []json.RawMessage `json:"configOptions"`
		CurrentModeID string            `json:"currentModeId"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return
	}
	switch head.SessionUpdate {
	case "config_option_update":
		if head.ConfigOptions != nil {
			log.ConfigOptions = head.ConfigOptions
		}
	case "current_mode_update":
		if head.CurrentModeID != "" && len(log.Modes) > 0 {
			var modes map[string]any
			if err := json.Unmarshal(log.Modes, &modes); err == nil {
				modes["currentModeId"] = head.CurrentModeID
				if encoded, err := json.Marshal(modes); err == nil {
					log.Modes = encoded
				}
			}
		}
	}
}
