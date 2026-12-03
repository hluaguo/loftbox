package acp_test

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/confined"
)

func BenchmarkListSavedConversations(b *testing.B) {
	root, err := confined.Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer root.Close()
	store, err := acp.NewSessionStore(root)
	if err != nil {
		b.Fatal(err)
	}
	base := time.Unix(1700000000, 0)
	for i := range 100 {
		meta := acp.SessionMeta{ID: fmt.Sprintf("task-%d", i), Agent: "loft", Title: "Research task", Created: base, Updated: base}
		if err := store.Create(meta, nil, nil, nil); err != nil {
			b.Fatal(err)
		}
		for j := range 100 {
			err := store.AppendUpdate(meta.ID, base.Add(time.Duration(j)*time.Second), json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Next step."}}`))
			if err != nil {
				b.Fatal(err)
			}
		}
	}
	for b.Loop() {
		rows, err := store.List()
		if err != nil || len(rows) != 100 {
			b.Fatalf("list returned %d conversations: %v", len(rows), err)
		}
	}
}
