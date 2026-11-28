package acp_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/confined"
)

func TestListSurvivesASessionFileWithoutAHeader(t *testing.T) {
	dir := t.TempDir()
	root, err := confined.Open(dir)
	if err != nil {
		t.Fatalf("confined open: %v", err)
	}
	t.Cleanup(func() { _ = root.Close() })
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatalf("session store: %v", err)
	}
	base := time.Now().UTC()
	meta := acp.SessionMeta{ID: "good", Agent: "loft", AgentSessionID: "a-good", Title: "kept", Created: base, Updated: base}
	if err := store.Create(meta, nil, nil, nil); err != nil {
		t.Fatalf("create session: %v", err)
	}
	partial := filepath.Join(dir, "partial.jsonl")
	if err := os.WriteFile(partial, []byte(`{"type":"header","id":"partial"`), 0o600); err != nil {
		t.Fatalf("write partial session: %v", err)
	}
	metas, err := store.List()
	if err != nil {
		t.Fatalf("List failed because one session file has no header: %v", err)
	}
	if len(metas) != 1 || metas[0].ID != "good" {
		t.Fatalf("List returned %d sessions (%v), want only the readable one", len(metas), metas)
	}
	if _, err := store.Read("partial"); err == nil {
		t.Fatal("Read of a session file with no header returned no error")
	}
}
