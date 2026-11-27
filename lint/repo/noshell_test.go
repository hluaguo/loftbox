package repo_test

import (
	"testing"

	"loftbox/lint/repo"
)

func TestShell(t *testing.T) {
	cases := map[string]struct {
		path string
		data string
		n    int
	}{
		"sh file":       {"scripts/a.sh", "echo", 1},
		"bash file":     {"a.bash", "echo", 1},
		"shebang":       {"scripts/loftbox", "#!/usr/bin/env bash\n", 1},
		"sh + shebang":  {"a.sh", "#!/bin/sh\n", 2},
		"nix script":    {"nix/a.nix", "pkgs.writeShellScriptBin \"x\" ''''", 1},
		"nix app":       {"nix/a.nix", "writeShellApplication { }", 1},
		"go file":       {"cmd/a.go", "package main", 0},
		"nix plain":     {"nix/a.nix", "{ pkgs }: pkgs.hello", 0},
		"hash not bang": {"a.txt", "# heading", 0},
	}
	for name, c := range cases {
		if got := repo.Shell(c.path, []byte(c.data)); len(got) != c.n {
			t.Errorf("%s: %d findings %v, want %d", name, len(got), got, c.n)
		}
	}
}
