package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func git(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", root, "-c", "user.email=t@t", "-c", "user.name=t"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func repoWith(t *testing.T, exemptions string) string {
	t.Helper()
	root := t.TempDir()
	write(t, root, map[string]string{
		"go.mod":               "module loftbox\n\ngo 1.27\n",
		"internal/host/a/a.go": "package a\n\nfunc F() {}\n",
		"lint/exemptions.json": `{"budget":0,"exemptions":[]}`,
	})
	git(t, root, "init", "-q", "-b", "main")
	git(t, root, "add", ".")
	git(t, root, "commit", "-q", "-m", "base")
	write(t, root, map[string]string{"lint/exemptions.json": exemptions})
	return root
}

func runVet(t *testing.T, root string, args ...string) (int, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := run(append([]string{"-C", root}, args...), &out, &errOut)
	return code, out.String() + errOut.String()
}

func TestCleanRepoPasses(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	if code, out := runVet(t, root); code != 0 {
		t.Fatalf("code %d\n%s", code, out)
	}
}

func TestBrowserFixtureFilesAreLinted(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{
		"internal/host/a/browser_test.go": "//go:build browser\n\npackage a\n\nimport \"testing\"\n\n// Fixture comment\nfunc TestBrowserFixture(t *testing.T) {}\n",
	})
	if code, out := runVet(t, root); code != 1 || !strings.Contains(out, "browser_test.go:7:1: nocomments") {
		t.Fatalf("browser fixture was not linted: code %d\n%s", code, out)
	}
}

func TestCachedVetRechecksEditedSource(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	for _, body := range []string{"package a\n\nfunc F() {}\n", "package a\n\n// changed\nfunc F() {}\n", "package a\n\nfunc F() {}\n"} {
		write(t, root, map[string]string{"internal/host/a/a.go": body})
		code, out := runVet(t, root)
		want := 0
		if strings.Contains(body, "// changed") {
			want = 1
		}
		if code != want || strings.Contains(out, "a.go:3:1: nocomments") != (want == 1) {
			t.Fatalf("code %d, want %d: %s", code, want, out)
		}
	}
}

func TestFindingsFailAndExemptionsSilence(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{
		"internal/host/a/b.go": "package a\n\n// G says hi.\nfunc G() {}\n",
		"scripts/run.sh":       "#!/bin/sh\n",
	})
	code, out := runVet(t, root)
	if code != 1 || !strings.Contains(out, "internal/host/a/b.go:3:1: nocomments") || strings.Count(out, "scripts/run.sh: noshell") != 2 {
		t.Fatalf("code %d\n%s", code, out)
	}
	write(t, root, map[string]string{"lint/exemptions.json": `{"budget":1,"exemptions":[{"rule":"nocomments","path":"internal/host/a/b.go","reason":"r"}]}`})
	code, out = runVet(t, root)
	if code != 1 || strings.Contains(out, "b.go:3:1") || !strings.Contains(out, "budget 1 is higher than 0 on main") {
		t.Fatalf("exemption not applied or budget raise accepted: code %d\n%s", code, out)
	}
}

func TestStaleExemptionFails(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{"lint/exemptions.json": `{"budget":1,"exemptions":[{"rule":"nocomments","path":"internal/host/a/a.go","reason":"r"}]}`})
	git(t, root, "add", ".")
	git(t, root, "commit", "-q", "-m", "raise")
	code, out := runVet(t, root)
	if code != 1 || !strings.Contains(out, "stale exemption nocomments internal/host/a/a.go") {
		t.Fatalf("code %d\n%s", code, out)
	}
}

func TestSandboxSkipsRepoChecksOnly(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{"scripts/run.sh": "#!/bin/sh\n", "internal/host/a/c.go": "package a\n\nfunc H() { panic(1) }\n"})
	code, out := runVet(t, root, "-sandbox")
	if code != 1 || strings.Contains(out, "noshell") || !strings.Contains(out, "nofatal") {
		t.Fatalf("code %d\n%s", code, out)
	}
}

func TestOxlintExemptionsBelongToOxlint(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{
		"agent/src/a.ts":       "export const a = 1\n",
		"lint/exemptions.json": `{"budget":2,"exemptions":[{"rule":"oxlint:loftbox-guard/no-comments","path":"agent/src/a.ts","reason":"r"},{"rule":"nosuchrule","path":"agent/src/a.ts","reason":"r"}]}`,
	})
	git(t, root, "add", ".")
	git(t, root, "commit", "-q", "-m", "raise")
	code, out := runVet(t, root)
	if code != 1 || strings.Contains(out, "oxlint:") || !strings.Contains(out, `unknown rule "nosuchrule"`) {
		t.Fatalf("code %d\n%s", code, out)
	}
}

func TestBatchingKeepsFindingsAndShowsBoundary(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	write(t, root, map[string]string{
		"internal/host/a/a.go":      "package a\n\nfunc Used() {}\n\nfunc deadA() {}\n",
		"internal/host/a/a_test.go": "package a\n\nimport \"testing\"\n\nfunc TestUsed(t *testing.T) { Used() }\n",
		"internal/host/b/b.go":      "package b\n\nimport \"loftbox/internal/host/a\"\n\nfunc B() { a.Used() }\n\nfunc deadB() {}\n",
	})
	code, one := runVet(t, root, "-sandbox", "-batch", "1")
	_, all := runVet(t, root, "-sandbox", "-batch", "100")
	if code != 1 {
		t.Fatalf("code %d\n%s", code, one)
	}
	if !strings.Contains(one, "batch 1/") || !strings.Contains(one, "batch 2/") {
		t.Fatalf("batch boundary missing:\n%s", one)
	}
	strip := func(out string) []string {
		var kept []string
		for _, line := range strings.Split(out, "\n") {
			if strings.Contains(line, "loftbox-vet: ") && strings.Contains(line, " batch ") {
				continue
			}
			if strings.TrimSpace(line) == "" {
				continue
			}
			kept = append(kept, line)
		}
		return kept
	}
	if got, want := strings.Join(strip(one), "\n"), strings.Join(strip(all), "\n"); got != want {
		t.Fatalf("batch 1 differs from batch 100:\n--- batch 1\n%s\n--- batch 100\n%s", got, want)
	}
	if !strings.Contains(one, "deadA is unused") || !strings.Contains(one, "deadB is unused") || strings.Contains(one, "Used is unused") {
		t.Fatalf("unused result changed under batching:\n%s", one)
	}
}

func TestBatchSizeMustBePositive(t *testing.T) {
	root := repoWith(t, `{"budget":0,"exemptions":[]}`)
	if code, out := runVet(t, root, "-batch", "0"); code != 2 || !strings.Contains(out, "-batch must be at least 1") {
		t.Fatalf("code %d\n%s", code, out)
	}
}
