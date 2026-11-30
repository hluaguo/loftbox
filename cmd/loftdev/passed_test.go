package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUnlessPassedRunsAgainWhenAnInputChanges(t *testing.T) {
	root := t.TempDir()
	t.Setenv(pricesOverride, "")
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(root, "web"), 0o700); err != nil {
		t.Fatal(err)
	}
	write("web/a.ts", "one")
	write("other.go", "one")
	var out bytes.Buffer
	e := &env{root: root, stdout: &out, stderr: &out}
	runs := 0
	fail := errors.New("suite failed")
	var result error
	run := func(want int, during func()) {
		t.Helper()
		err := e.unlessPassed("web/app", []string{"web"}, func() error {
			runs++
			if during != nil {
				during()
			}
			return result
		})
		if !errors.Is(err, result) || runs != want {
			t.Fatalf("runs = %d, err = %v; want %d runs, err %v", runs, err, want, result)
		}
	}
	result = fail
	run(1, nil)
	run(2, nil)
	result = nil
	run(3, nil)
	run(3, nil)
	if !strings.Contains(out.String(), "web/app unchanged since it last passed") {
		t.Fatalf("skip is silent: %q", out.String())
	}
	write("other.go", "two")
	run(3, nil)
	write("web/a.ts", "two")
	run(4, nil)
	write("web/untracked.ts", "new")
	run(5, nil)
	if err := os.Remove(filepath.Join(root, "web/untracked.ts")); err != nil {
		t.Fatal(err)
	}
	run(6, func() { write("web/a.ts", "edited while running") })
	run(7, nil)
	run(7, nil)
	t.Setenv(pricesOverride, "/elsewhere.json")
	run(8, nil)
}
