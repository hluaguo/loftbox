package sessionarchive

import (
	"regexp"
	"time"

	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

const (
	ControlPath       = "/_loftbox/control/sessions"
	ControlHeader     = "X-Loftbox-Session-Control"
	ManifestName      = "manifest.json"
	Version           = 1
	HistoryCaptured   = "captured"
	HistoryPending    = "pending"
	HistoryUnreadable = "unreadable"
)

var sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func ValidSessionID(id string) bool { return sessionIDPattern.MatchString(id) }

func ControlKey(key secret.Value) secret.Value { return key.HMAC("agent-session-control-v1") }

type Session struct {
	ID               string    `json:"id"`
	Agent            string    `json:"agent"`
	Created          time.Time `json:"created"`
	Updated          time.Time `json:"updated"`
	Busy             bool      `json:"busy"`
	AwaitingApproval bool      `json:"awaitingApproval"`
	History          string    `json:"history"`
}

type Coverage struct {
	Agent string `json:"agent"`
	State string `json:"state"`
}

type Inventory struct {
	Sessions []Session  `json:"sessions"`
	Agents   []Coverage `json:"agents"`
}

type Entry struct {
	Session
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256,omitempty"`
}

type Manifest struct {
	Version    int        `json:"version"`
	Tenant     tenant.ID  `json:"tenant"`
	CapturedAt time.Time  `json:"capturedAt"`
	Agents     []Coverage `json:"agents"`
	Sessions   []Entry    `json:"sessions"`
}

func EntryName(id string) string { return "sessions/" + id + ".jsonl" }
