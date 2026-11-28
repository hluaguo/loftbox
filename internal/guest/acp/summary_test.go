package acp_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/confined"
)

func TestSummaryMatchesReadOnATruncatedHeaderAndTitle(t *testing.T) {
	dir := t.TempDir()
	root, err := confined.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().UTC().Truncate(time.Second)
	big, err := json.Marshal(map[string]any{"id": "big"})
	if err != nil {
		t.Fatal(err)
	}
	big = append(big[:len(big)-1], []byte(`,"padding":"`)...)
	for range 20000 {
		big = append(big, 'x')
	}
	big = append(big, []byte(`"}`)...)
	meta := acp.SessionMeta{ID: "big", Agent: "loft", AgentSessionID: "a-big", Title: "header title", Created: base, Updated: base}
	if err := store.Create(meta, []json.RawMessage{big}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendTitle("big", base.Add(time.Second), "derived title"); err != nil {
		t.Fatal(err)
	}
	for i := range 50 {
		if err := store.AppendUpdate("big", base.Add(time.Duration(i)*time.Second), json.RawMessage(`{"sessionUpdate":"agent_message_chunk"}`)); err != nil {
			t.Fatal(err)
		}
	}
	sum, err := store.Summary("big")
	if err != nil {
		t.Fatalf("Summary: %v", err)
	}
	full, err := store.Read("big")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if sum.Title != "derived title" || sum.Title != full.Meta.Title {
		t.Fatalf("title %q, Read says %q", sum.Title, full.Meta.Title)
	}
	if sum.ID != full.Meta.ID || sum.Agent != full.Meta.Agent || !sum.Created.Equal(full.Meta.Created) {
		t.Fatalf("summary %+v, read %+v", sum, full.Meta)
	}
	if sum.Updated.Before(full.Meta.Updated) {
		t.Fatalf("summary updated %s, read %s", sum.Updated, full.Meta.Updated)
	}
	if _, err := os.Stat(filepath.Join(dir, "big.jsonl")); err != nil {
		t.Fatal(err)
	}
}
