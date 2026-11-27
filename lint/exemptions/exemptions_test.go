package exemptions_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/lint/exemptions"
)

func known(rule string) bool { return rule == "nocomments" }

func TestValidateRejectsEveryBypass(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "a.go"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	f := exemptions.File{Budget: 1, Exemptions: []exemptions.Entry{
		{Rule: "nocomments", Path: "a.go", Reason: "r"},
		{Rule: "nocomments", Path: "a.go", Reason: "r"},
		{Rule: "nocomments", Path: "*.go", Reason: "r"},
		{Rule: "nocomments", Path: "../a.go", Reason: "r"},
		{Rule: "nocomments", Path: "b.go", Reason: " "},
		{Rule: "made-up", Path: "a.go", Reason: "r"},
		{Rule: "nocomments", Path: "gone.go", Reason: "r"},
	}}
	got := f.Validate(root, known)
	want := []string{"exceed budget", "duplicate", "globs", "repo-relative", "missing reason", "unknown rule", "not a file"}
	if len(got) != len(want) {
		t.Fatalf("got %d errors %v, want %d", len(got), got, len(want))
	}
	for i, w := range want {
		if !strings.Contains(got[i].Error(), w) {
			t.Errorf("error %d = %q, want %q", i, got[i], w)
		}
	}
}

func TestParseRejectsUnknownFields(t *testing.T) {
	if _, err := exemptions.Parse([]byte(`{"budget":0,"exemptions":[],"allow":["*"]}`)); err == nil {
		t.Fatal("unknown field accepted")
	}
}

func TestRatchet(t *testing.T) {
	f := exemptions.File{Budget: 3}
	if err := f.Ratchet(nil); err != nil {
		t.Fatalf("no base: %v", err)
	}
	if err := f.Ratchet([]byte(`{"budget":3,"exemptions":[]}`)); err != nil {
		t.Fatalf("equal budget: %v", err)
	}
	if err := f.Ratchet([]byte(`{"budget":2,"exemptions":[]}`)); err == nil {
		t.Fatal("raised budget accepted")
	}
}

func TestStale(t *testing.T) {
	f := exemptions.File{Budget: 2, Exemptions: []exemptions.Entry{
		{Rule: "nocomments", Path: "a.go", Reason: "r"},
		{Rule: "nocomments", Path: "b.go", Reason: "r"},
	}}
	m := f.Matcher()
	if !m.Exempt("nocomments", "a.go") || m.Exempt("nocomments", "c.go") {
		t.Fatal("matcher mismatch")
	}
	err := m.Stale(known)
	if err == nil || !strings.Contains(err.Error(), "b.go") || strings.Contains(err.Error(), "a.go") {
		t.Fatalf("stale = %v", err)
	}
}
