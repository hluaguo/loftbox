package main

import (
	"strings"
	"testing"
)

func TestCheckFastArgs(t *testing.T) {
	for _, tc := range []struct {
		args []string
		fast bool
		err  string
	}{
		{nil, false, ""},
		{[]string{"--fast"}, true, ""},
		{[]string{"-fast"}, true, ""},
		{[]string{"--fast", "-fast"}, true, ""},
		{[]string{"--slow"}, false, "unknown argument"},
		{[]string{"host"}, false, "unknown argument"},
	} {
		fast, err := checkFast(tc.args)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("checkFast(%q): err %v, want %q", tc.args, err, tc.err)
			}
			continue
		}
		if err != nil || fast != tc.fast {
			t.Fatalf("checkFast(%q): fast %v, err %v, want %v", tc.args, fast, err, tc.fast)
		}
	}
}

func TestFastSkipsNameEverySkippedStep(t *testing.T) {
	for _, nix := range []bool{false, true} {
		got := strings.Join(fastSkips(nix), "\n")
		for _, step := range []string{"pi-ai pin", "gateway end to end", "fixture smoke", "nix checks"} {
			if !strings.Contains(got, step) {
				t.Fatalf("fastSkips(%v) is missing %s: %q", nix, step, got)
			}
		}
		if nix != strings.Contains(got, "builds only .#loftbox-vet") {
			t.Fatalf("fastSkips(%v) nix line: %q", nix, got)
		}
	}
}

func TestNixOnPath(t *testing.T) {
	if nixOnPath(&env{nix: []string{"definitely-not-a-nix-command"}}) {
		t.Fatal("missing command reported as nix")
	}
	if nixOnPath(&env{}) {
		t.Fatal("empty nix command reported as available")
	}
}
