package main

import (
	"bytes"
	"errors"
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

func TestPnpmVerifiesEachWorkspaceOnce(t *testing.T) {
	e := &env{}
	var calls []string
	fail := errors.New("install failed")
	install := func(dir string) error {
		calls = append(calls, dir)
		if len(calls) == 1 {
			return fail
		}
		return nil
	}
	if err := e.ensureInstall("web/portal", install); !errors.Is(err, fail) {
		t.Fatalf("install error = %v", err)
	}
	for _, pkg := range []string{"web/portal", "web/admin", "web/workspace", "agent", oxlintDir, browserDir, browserDir} {
		if err := e.ensureInstall(pkg, install); err != nil {
			t.Fatal(err)
		}
	}
	if got := strings.Join(calls, ","); got != "web,web,agent,lint/oxlint,web/e2e" {
		t.Fatalf("install roots: %s", got)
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
