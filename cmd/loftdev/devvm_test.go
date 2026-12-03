package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUpSelectsLiveProfileExplicitly(t *testing.T) {
	for _, tc := range []struct {
		args      []string
		key, attr string
		bad       bool
	}{
		{nil, "", devVMAttr, false},
		{[]string{"--deepseek-key-file", "/private/key"}, "/private/key", ".#nixosConfigurations.dev-deepseek.config.system.build.vm", false},
		{[]string{"--deepseek-key-file"}, "", "", true},
		{[]string{"--deepseek-key-file", ""}, "", "", true},
		{[]string{"other"}, "", "", true},
	} {
		key, attr, err := parseUp(tc.args)
		if (err != nil) != tc.bad || key != tc.key || attr != tc.attr {
			t.Fatalf("parseUp(%q) = %q, %q, %v", tc.args, key, attr, err)
		}
	}
}

func TestStageDeepSeekKeyIsPrivateAndRejectsEmptyInput(t *testing.T) {
	dir := t.TempDir()
	source, dest := filepath.Join(dir, "input"), filepath.Join(dir, "runtime")
	if err := os.WriteFile(source, []byte(" smoke-credential\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dest, []byte("old"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := stageDeepSeekKey(source, dest); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(dest)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("credential mode %v", info.Mode())
	}
	raw, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "smoke-credential" {
		t.Fatal("credential was not normalized")
	}
	if err := os.WriteFile(source, []byte(" \n"), 0600); err != nil {
		t.Fatal(err)
	}
	err = stageDeepSeekKey(source, dest)
	if err == nil || strings.Contains(err.Error(), "smoke-credential") {
		t.Fatal("empty input must fail without disclosing the key")
	}
	raw, err = os.ReadFile(dest)
	if err != nil || string(raw) != "smoke-credential" {
		t.Fatal("invalid input replaced the previous key")
	}
}
