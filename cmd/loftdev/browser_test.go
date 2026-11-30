package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChromiumPathOverride(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("LOFTBOX_CHROMIUM", exe)
	got, err := chromiumPath()
	if err != nil || got != exe {
		t.Fatalf("chromium override: %q, %v; want %q", got, err, exe)
	}
	t.Setenv("LOFTBOX_CHROMIUM", filepath.Join(t.TempDir(), "not-a-browser"))
	if _, err := chromiumPath(); err == nil || !strings.Contains(err.Error(), "LOFTBOX_CHROMIUM") {
		t.Fatalf("invalid chromium override: %v", err)
	}
}

func TestChromiumPathFallsBackToPlaywrightBrowser(t *testing.T) {
	t.Setenv("LOFTBOX_CHROMIUM", "")
	t.Setenv("PATH", t.TempDir())
	if got, err := chromiumPath(); err != nil || got != "" {
		t.Fatalf("no system chromium: %q, %v", got, err)
	}
}
