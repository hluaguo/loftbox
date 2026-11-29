package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLintOnly(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
		err  string
	}{
		{nil, "all", ""},
		{[]string{"--only", "go"}, "go", ""},
		{[]string{"-only", "web"}, "web", ""},
		{[]string{"--only=web"}, "web", ""},
		{[]string{"-only=go"}, "go", ""},
		{[]string{"--only", "nope"}, "", `--only "nope"`},
		{[]string{"--only"}, "", "--only needs"},
		{[]string{"--help"}, "", "usage: loftdev lint"},
		{[]string{"--verbose"}, "", "unknown argument"},
	} {
		got, err := lintOnly(tc.args)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("lintOnly(%q): err %v, want %q", tc.args, err, tc.err)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("lintOnly(%q): %q, %v, want %q", tc.args, got, err, tc.want)
		}
	}
}

func TestMemLimited(t *testing.T) {
	t.Setenv("LOFTDEV_VET_MEMLIMIT", "")
	env := memLimited([]string{"PATH=/bin", "GOMEMLIMIT=9GiB"})
	joined := strings.Join(env, "\n")
	if strings.Contains(joined, "GOMEMLIMIT=9GiB") {
		t.Fatalf("memLimited kept an outer GOMEMLIMIT: %q", env)
	}
	if !strings.Contains(joined, "GOMEMLIMIT="+vetMemLimit) {
		t.Fatalf("memLimited did not add the default: %q", env)
	}
	t.Setenv("LOFTDEV_VET_MEMLIMIT", "512MiB")
	env = memLimited(nil)
	if len(env) != 1 || env[0] != "GOMEMLIMIT=512MiB" {
		t.Fatalf("memLimited override: %q", env)
	}
}

func TestPnpmInstallIsKeyedOnTheWorkspaceRoot(t *testing.T) {
	for _, pkg := range []string{"web/portal", "web/admin", "web/workspace", "web/desktop", "web"} {
		dir, marker := pnpmInstallFor(pkg)
		if dir != "web" || marker != "web/node_modules" {
			t.Fatalf("pnpmInstallFor(%q) = %q, %q, want the web workspace root", pkg, dir, marker)
		}
	}
	for _, pkg := range []string{"agent", oxlintDir} {
		dir, marker := pnpmInstallFor(pkg)
		if dir != pkg || marker != pkg+"/node_modules" {
			t.Fatalf("pnpmInstallFor(%q) = %q, %q, want its own node_modules", pkg, dir, marker)
		}
	}
}

func TestPnpmNeedsInstallProbesOnceForEveryWebApp(t *testing.T) {
	root := t.TempDir()
	for _, pkg := range []string{"web/portal", "web/admin", "web/workspace", "web/desktop"} {
		if !pnpmNeedsInstall(root, pkg) {
			t.Fatalf("fresh checkout: %s did not need an install", pkg)
		}
		if err := os.MkdirAll(filepath.Join(root, pkg, "node_modules"), 0o755); err != nil {
			t.Fatal(err)
		}
		if !pnpmNeedsInstall(root, pkg) {
			t.Fatalf("%s/node_modules without the workspace root counted as installed", pkg)
		}
	}
	if err := os.MkdirAll(filepath.Join(root, "web", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, pkg := range []string{"web/portal", "web/admin", "web/workspace", "web/desktop"} {
		if pnpmNeedsInstall(root, pkg) {
			t.Fatalf("web/node_modules present but %s still wants an install", pkg)
		}
	}
}

func TestPnpmNeedsInstallKeepsAgentAndOxlint(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "web", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, pkg := range []string{"agent", oxlintDir} {
		if !pnpmNeedsInstall(root, pkg) {
			t.Fatalf("%s was served by web/node_modules", pkg)
		}
		if err := os.MkdirAll(filepath.Join(root, pkg, "node_modules"), 0o755); err != nil {
			t.Fatal(err)
		}
		if pnpmNeedsInstall(root, pkg) {
			t.Fatalf("%s still wants an install with its own node_modules", pkg)
		}
	}
}

func TestTimedPrintsStepAndDuration(t *testing.T) {
	var out bytes.Buffer
	e := &env{stdout: &out}
	if err := e.timed("go test", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if !strings.Contains(got, "== go test\n") || !strings.Contains(got, "   go test: ") {
		t.Fatalf("timed output: %q", got)
	}
	want := errors.New("boom")
	if err := e.timed("fails", func() error { return want }); !errors.Is(err, want) {
		t.Fatalf("timed swallowed the error: %v", err)
	}
}
