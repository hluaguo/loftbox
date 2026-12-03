package acp_test

import (
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/confined"
)

type listCost struct {
	millis float64
	bytes  uint64
}

func measureList(t *testing.T, sessions, updates int) listCost {
	t.Helper()
	root, err := confined.Open(t.TempDir())
	if err != nil {
		t.Fatalf("confined open: %v", err)
	}
	t.Cleanup(func() { _ = root.Close() })
	store, err := acp.NewSessionStore(root)
	if err != nil {
		t.Fatalf("session store: %v", err)
	}
	base := time.Now().UTC()
	update := json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"` + strings.Repeat("x", 200) + `"}}`)
	for i := range sessions {
		id := fmt.Sprintf("s%03d", i)
		meta := acp.SessionMeta{ID: id, Agent: "loft", AgentSessionID: "a-" + id, Title: "session " + id, Created: base, Updated: base}
		if err := store.Create(meta, nil, nil, nil); err != nil {
			t.Fatalf("create %s: %v", id, err)
		}
		for j := range updates {
			if err := store.AppendUpdate(id, base.Add(time.Duration(j)*time.Millisecond), update); err != nil {
				t.Fatalf("append %s: %v", id, err)
			}
		}
	}
	if _, err := store.List(); err != nil {
		t.Fatalf("warm list: %v", err)
	}
	// Warm the filesystem above, but measure decoding without a prior summary snapshot.
	store, err = acp.NewSessionStore(root)
	if err != nil {
		t.Fatal(err)
	}
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	start := time.Now()
	metas, err := store.List()
	elapsed := time.Since(start)
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(metas) != sessions {
		t.Fatalf("listed %d sessions, want %d", len(metas), sessions)
	}
	return listCost{millis: float64(elapsed.Microseconds()) / 1000, bytes: after.TotalAlloc - before.TotalAlloc}
}

func TestSessionListCostDoesNotGrowWithUpdates(t *testing.T) {
	const sessions = 20
	small := measureList(t, sessions, 4)
	large := measureList(t, sessions, 1000)
	t.Logf("List of %d sessions, 4 updates each: %.2f ms, %.1f KiB per session; 1000 updates each: %.2f ms, %.1f KiB per session",
		sessions,
		small.millis, float64(small.bytes)/sessions/1024,
		large.millis, float64(large.bytes)/sessions/1024)
	const perSessionCap = 64 << 10
	if per := large.bytes / sessions; per > perSessionCap*listCostScale {
		t.Fatalf("List allocated %d bytes (%.1f KiB) per session with 1000 updates against %.1f KiB with 4: its cost grows with session length, so opening the session list reads every update ever written, over the %d KiB budget",
			per, float64(per)/1024, float64(small.bytes/sessions)/1024, perSessionCap*listCostScale/1024)
	}
}
