package main

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestUsageListsEveryCommandWithPurpose(t *testing.T) {
	got := usage()
	for name, c := range commands {
		if !strings.Contains(got, c.usage) || !strings.Contains(got, c.purpose) {
			t.Fatalf("usage is missing %s: %q", name, got)
		}
	}
}

func TestHelpForCommand(t *testing.T) {
	c := commands["lint"]
	got := helpFor(c)
	if !strings.Contains(got, "usage: loftdev "+c.usage) || !strings.Contains(got, c.purpose) {
		t.Fatalf("help: %q", got)
	}
}

func TestCheckLintAndBrowserShareLock(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	e := &env{stderr: io.Discard}
	wait, cancel := context.WithCancel(t.Context())
	cancel()
	calls := 0
	child := command{run: func(context.Context, *env, []string) error { calls++; return nil }}
	parent := command{run: func(ctx context.Context, _ *env, _ []string) error {
		if err := runCommand(wait, e, child, []string{"lint"}); !errors.Is(err, context.Canceled) {
			t.Fatalf("waiting lint: %v", err)
		}
		if err := runCommand(wait, e, child, []string{"e2e"}); !errors.Is(err, context.Canceled) {
			t.Fatalf("waiting browser tests: %v", err)
		}
		return runCommand(ctx, e, child, []string{"test", "gateway"})
	}}
	if err := runCommand(t.Context(), e, parent, []string{"check", "--fast"}); err != nil {
		t.Fatal(err)
	}
	if err := runCommand(t.Context(), e, child, []string{"lint"}); err != nil {
		t.Fatal(err)
	}
	if err := runCommand(t.Context(), e, child, []string{"e2e"}); err != nil {
		t.Fatal(err)
	}
	if calls != 3 {
		t.Fatalf("ran %d child commands", calls)
	}
}
