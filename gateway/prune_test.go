package gateway_test

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loftbox/gateway"
)

func request(id string, at time.Time) gateway.Request {
	return gateway.Request{ID: id, TS: at, Tenant: alice, Model: "stub-completions", Provider: "stub", TokensIn: 10, TokensOut: 5, CostUSD: 0.01, Status: 200}
}

func TestPruneRequestsKeepsTheRecentRows(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "gateway.db")
	store, err := gateway.OpenStore(ctx, path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()
	now := time.Now().UTC()
	for i := range 2000 {
		if err := store.Record(ctx, request(fmt.Sprintf("old-%04d", i), now.Add(-60*24*time.Hour)), now); err != nil {
			t.Fatalf("record old: %v", err)
		}
	}
	for i := range 5 {
		if err := store.Record(ctx, request(fmt.Sprintf("new-%d", i), now), now); err != nil {
			t.Fatalf("record new: %v", err)
		}
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	kept, err := store.Requests(ctx, alice, time.Time{}, 5000)
	if err != nil {
		t.Fatalf("requests: %v", err)
	}
	removed, err := store.PruneRequests(ctx, now.Add(-30*24*time.Hour))
	if err != nil {
		t.Fatalf("prune: %v", err)
	}
	after, err := store.Requests(ctx, alice, time.Time{}, 5000)
	if err != nil {
		t.Fatalf("requests: %v", err)
	}
	t.Logf("db %d KiB with %d rows; pruned %d; %d rows left", before.Size()/1024, len(kept), removed, len(after))
	if removed != 2000 {
		t.Fatalf("pruned %d rows, want 2000", removed)
	}
	if len(after) != 5 {
		t.Fatalf("%d rows left, want the 5 recent ones", len(after))
	}
	if len(kept) != 2005 {
		t.Fatalf("%d rows before the prune, want 2005", len(kept))
	}
}
