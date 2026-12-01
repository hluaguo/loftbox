package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestGoPackageArg(t *testing.T) {
	for in, want := range map[string]string{
		"./gateway":              "./gateway",
		"gateway":                "./gateway",
		"gateway/...":            "./gateway/...",
		"loftbox/internal/addr":  "./internal/addr",
		"internal/shared/tenant": "./internal/shared/tenant",
		"../lint/cmd":            "../lint/cmd",
	} {
		if got := goPackageArg(in); got != want {
			t.Fatalf("goPackageArg(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAppTestDir(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"agent", "claude", "codex", "web/portal", "web/admin", "web/workspace", "web/desktop"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, dir, "package.json"), []byte("{}"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	e := &env{root: root}
	for in, want := range map[string]string{
		"agent":         "agent",
		"claude":        "claude",
		"codex":         "codex",
		"portal":        "web/portal",
		"admin":         "web/admin",
		"workspace":     "web/workspace",
		"web/portal":    "web/portal",
		"web/admin":     "web/admin",
		"web/workspace": "web/workspace",
		"desktop":       "web/desktop",
		"web/desktop":   "web/desktop",
	} {
		if got, ok := appTestDir(e, in); !ok || got != want {
			t.Fatalf("appTestDir(%q) = %q, %v, want %q", in, got, ok, want)
		}
	}
	if _, ok := appTestDir(e, "gateway"); ok {
		t.Fatal("gateway is not an app")
	}
}

func TestRunTestNeedsTarget(t *testing.T) {
	if err := runTest(t.Context(), &env{}, nil); err == nil {
		t.Fatal("test without a target passed")
	}
}
