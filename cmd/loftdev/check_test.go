package main

import (
	"strings"
	"testing"
)

func TestCheckModeArgs(t *testing.T) {
	for _, tc := range []struct {
		args []string
		mode checkMode
		err  string
	}{
		{nil, checkMode{}, ""},
		{[]string{"--fast"}, checkMode{fast: true}, ""},
		{[]string{"-fast"}, checkMode{fast: true}, ""},
		{[]string{"--fast", "-fast"}, checkMode{fast: true}, ""},
		{[]string{"--local"}, checkMode{local: true}, ""},
		{[]string{"--local", "--fast"}, checkMode{fast: true, local: true}, ""},
		{[]string{"-fast", "-local"}, checkMode{fast: true, local: true}, ""},
		{[]string{"--slow"}, checkMode{}, "unknown argument"},
		{[]string{"host"}, checkMode{}, "unknown argument"},
	} {
		mode, err := parseCheckMode(tc.args)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("parseCheckMode(%q): err %v, want %q", tc.args, err, tc.err)
			}
			continue
		}
		if err != nil || mode != tc.mode {
			t.Fatalf("parseCheckMode(%q): mode %+v, err %v, want %+v", tc.args, mode, err, tc.mode)
		}
	}
}

func TestFastSkipsNameEverySkippedStep(t *testing.T) {
	for _, nix := range []bool{false, true} {
		mode := checkMode{fast: true}
		got := strings.Join(mode.skips(nix), "\n")
		for _, step := range []string{"unchanged suites", "headless Playwright", "pi-ai pin", "gateway end to end", "fixture smoke", "nix checks"} {
			if !strings.Contains(got, step) {
				t.Fatalf("fast mode with nix=%v is missing %s: %q", nix, step, got)
			}
		}
		if nix != strings.Contains(got, "builds only .#loftbox-vet") {
			t.Fatalf("fast mode with nix=%v nix line: %q", nix, got)
		}
	}
}

func TestLocalCheckKeepsBrowserAndSkipsNix(t *testing.T) {
	e := &env{nix: []string{"go"}}
	if !(checkMode{fast: true}).buildNixVet(e) {
		t.Fatal("fast check did not detect the available command")
	}
	for _, fast := range []bool{false, true} {
		mode := checkMode{local: true, fast: fast}
		if mode.buildNixVet(e) {
			t.Fatal("local check would invoke nix")
		}
		got := strings.Join(mode.skips(false), "\n")
		if !strings.Contains(got, "nix checks: --local") || strings.Contains(got, "headless Playwright") != fast {
			t.Fatalf("local mode with fast=%v skipped: %q", fast, got)
		}
	}
	if got := (checkMode{}).skips(false); len(got) != 0 {
		t.Fatalf("full check skips %v", got)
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
