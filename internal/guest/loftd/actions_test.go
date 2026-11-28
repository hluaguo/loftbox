package loftd_test

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/shared/confined"
)

func TestActionsLogRotatesAtItsCap(t *testing.T) {
	dir := t.TempDir()
	root, err := confined.Open(dir)
	if err != nil {
		t.Fatalf("confined root: %v", err)
	}
	defer root.Close()
	const limit = 64 << 10
	log, err := loftd.OpenActionsLog(root, "actions.jsonl", limit)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	line := []byte(fmt.Sprintf(`{"ts":"2026-01-01T00:00:00Z","kind":"input","action":"%s","decision":"allow"}`+"\n", strings.Repeat("x", 100)))
	wrote := 0
	for range 3000 {
		if _, err := log.Write(line); err != nil {
			t.Fatalf("write: %v", err)
		}
		wrote += len(line)
	}
	info, err := os.Stat(filepath.Join(dir, "actions.jsonl"))
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	rotated, err := os.Stat(filepath.Join(dir, "actions.jsonl.1"))
	if err != nil {
		t.Fatalf("no rotated log: %v", err)
	}
	t.Logf("wrote %d KiB through a %d KiB cap: %d KiB live, %d KiB rotated", wrote/1024, limit/1024, info.Size()/1024, rotated.Size()/1024)
	if info.Size() > limit {
		t.Fatalf("live log is %d bytes, above the %d byte limit", info.Size(), limit)
	}
	if got := rotated.Size() + info.Size(); got > 2*limit+int64(len(line)) {
		t.Fatalf("live plus rotated is %d bytes, want at most two limits", got)
	}
	live, err := os.ReadFile(filepath.Join(dir, "actions.jsonl"))
	if err != nil {
		t.Fatalf("read live: %v", err)
	}
	if !bytes.HasSuffix(live, line) {
		t.Fatal("the newest action is not in the live log")
	}
}

func TestActionsLogStartsFromTheExistingSize(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "actions.jsonl")
	if err := os.WriteFile(path, bytes.Repeat([]byte("x"), 40<<10), 0o600); err != nil {
		t.Fatalf("seed: %v", err)
	}
	root, err := confined.Open(dir)
	if err != nil {
		t.Fatalf("confined root: %v", err)
	}
	defer root.Close()
	log, err := loftd.OpenActionsLog(root, "actions.jsonl", 64<<10)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := log.Write([]byte("one more\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if info.Size() != 40<<10+int64(len("one more\n")) {
		t.Fatalf("appended to a log of %d bytes under the cap and got %d, want the old size plus the line", 40<<10, info.Size())
	}
}
