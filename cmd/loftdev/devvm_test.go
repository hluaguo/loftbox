package main

import (
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"loftbox/internal/shared/secret"
)

func TestDevUpProfiles(t *testing.T) {
	for _, tc := range []struct {
		args    []string
		profile devProfile
	}{
		{nil, devOffline},
		{[]string{"--deepseek"}, devDeepSeek},
		{[]string{"-deepseek"}, devDeepSeek},
		{[]string{"--real"}, ""},
		{[]string{"--deepseek", "extra"}, ""},
	} {
		got, err := devUpProfile(tc.args)
		if got != tc.profile || (err == nil) != (tc.profile != "") {
			t.Fatalf("up %q: profile %q, err %v", tc.args, got, err)
		}
		if err == nil && got.vmAttr() != ".#nixosConfigurations."+string(tc.profile)+".config.system.build.vm" {
			t.Fatalf("unexpected VM attribute %s", got.vmAttr())
		}
	}
}

func TestDevUpRequiresDeepSeekKeyBeforeBoot(t *testing.T) {
	t.Setenv(deepSeekKeyName, "fixture-env-key")
	e := &env{root: t.TempDir(), stdout: io.Discard, stderr: io.Discard}
	if err := runUp(t.Context(), e, []string{"--deepseek"}); err == nil || !strings.Contains(err.Error(), "create .dev.env") {
		t.Fatalf("missing key file: %v", err)
	}
	if err := os.WriteFile(filepath.Join(e.root, devEnvFile), []byte("DEEPSEEK_API_KEY=\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := runUp(t.Context(), e, []string{"--deepseek"}); err == nil || !strings.Contains(err.Error(), "non-empty key") {
		t.Fatalf("empty key file: %v", err)
	}
	if _, err := os.Stat(e.lab()); !os.IsNotExist(err) {
		t.Fatalf("up created the lab without a key: %v", err)
	}
}

func TestDevOfflineDoesNotReadDotenv(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, devEnvFile), []byte("DEEPSEEK_API_KEY=\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if key, err := devOffline.providerKey(root); err != nil || !key.IsZero() {
		t.Fatalf("offline up read the key file: %v", err)
	}
}

func TestDevDeepSeekCredentialTravelsOnlyOnSSHStdin(t *testing.T) {
	const value = "fixture-dev-provider-key"
	t.Setenv(deepSeekKeyName, "fixture-environment-key")
	e := &env{root: t.TempDir(), nix: []string{"nix"}, stdout: io.Discard, stderr: io.Discard}
	ssh, err := e.devDeepSeekSSH(t.Context(), secret.New([]byte(value)))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(ssh.Args, "-T") || !strings.Contains(ssh.Args[len(ssh.Args)-1], devDeepSeekCredential) {
		t.Fatal("credential must be written in the dev host without a terminal")
	}
	for _, entry := range append(slices.Clone(ssh.Args), ssh.Env...) {
		if strings.Contains(entry, value) || strings.HasPrefix(entry, deepSeekKeyName+"=") {
			t.Fatal("provider credential leaked into SSH args or environment")
		}
	}
	got, err := secret.Read(ssh.Stdin, 4096)
	if err != nil || !got.EqualString(value) {
		t.Fatalf("credential was not delivered through SSH stdin: %v", err)
	}
	for _, profile := range []devProfile{devOffline, devDeepSeek} {
		build := e.nixCommand(t.Context(), "build", profile.vmAttr())
		for _, entry := range append(slices.Clone(build.Args), build.Env...) {
			if strings.Contains(entry, value) || strings.HasPrefix(entry, deepSeekKeyName+"=") {
				t.Fatal("provider credential leaked into Nix args or environment")
			}
		}
	}
}
