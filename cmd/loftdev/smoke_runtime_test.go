package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"loftbox/gateway"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
)

func TestSmokeUsesPrivateTempDirectoryAndRemovesItOnFailure(t *testing.T) {
	checkout := t.TempDir()
	cache := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	failure := errors.New("fixture failure")
	var dir string
	err := withSmokeDir(&env{root: checkout}, func(path string) error {
		dir = path
		if filepath.Dir(dir) != filepath.Join(cache, "loftdev") {
			t.Fatalf("smoke dir %s is not in the external cache", dir)
		}
		info, err := os.Stat(dir)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o700 {
			t.Fatalf("smoke dir mode %o, want 0700", info.Mode().Perm())
		}
		return failure
	})
	if !errors.Is(err, failure) {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("smoke directory remained after failure: %v", err)
	}
	t.Setenv("XDG_CACHE_HOME", filepath.Join(checkout, "cache"))
	t.Setenv("TMPDIR", cache)
	dir, err = smokeDir(checkout)
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if filepath.Dir(dir) != cache {
		t.Fatalf("smoke did not fall back to an external temporary directory: %s", dir)
	}
}

func TestSmokeClientEnvironmentDoesNotInheritCredentials(t *testing.T) {
	dir := t.TempDir()
	for _, key := range []string{"DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "CODEX_HOME", "LOFT_E2E_DIR", "NODE_OPTIONS"} {
		t.Setenv(key, "inherited-fixture-value")
	}
	env := smokeEnvironment(dir)
	if slices.ContainsFunc(env, func(entry string) bool { return strings.Contains(entry, "inherited-fixture-value") }) {
		t.Fatal("smoke client inherited an account credential or runtime override")
	}
	for _, entry := range []string{"HOME=" + filepath.Join(dir, "home"), "TMPDIR=" + filepath.Join(dir, "tmp"), "LOFT_E2E_DIR=" + dir} {
		if !slices.Contains(env, entry) {
			t.Fatalf("missing isolated runtime setting %s", entry)
		}
	}
}

func TestFixtureListenerClosesWhenRunFails(t *testing.T) {
	failure := errors.New("fixture failure")
	var localURL string
	client := httpx.Client(time.Second)
	defer client.CloseIdleConnections()
	err := withFixture(t.Context(), http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}), func(bind addr.Bind) error {
		localURL = bind.URL()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, localURL, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent {
			t.Fatalf("fixture status %d", resp.StatusCode)
		}
		return failure
	})
	if !errors.Is(err, failure) {
		t.Fatal(err)
	}
	client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, localURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	if resp, err := client.Do(req); err == nil {
		resp.Body.Close()
		t.Fatal("fixture still accepted connections after cleanup")
	}
}

func TestDevVMAndGatewaySmokeShareStubCatalog(t *testing.T) {
	catalog, err := gateway.LoadPrices(stubModelCatalog)
	if err != nil {
		t.Fatal(err)
	}
	models, err := stubModels(addr.Loopback(12345).URL())
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 3 {
		t.Fatalf("want three native fixture formats, got %d", len(models))
	}
	for i, api := range []gateway.API{gateway.Completions, gateway.Responses, gateway.Messages} {
		model := models[i]
		original := catalog.Models[i]
		if original.BaseURL != fixtureBaseURL(api, addr.Loopback(addr.StubProviderPort).URL()) ||
			model.BaseURL != fixtureBaseURL(api, addr.Loopback(12345).URL()) || model.ID != "stub-"+string(api) ||
			model.API != api || model.Provider != "stub" || model.Cost == nil {
			t.Fatalf("invalid stub catalog entry %s", model.ID)
		}
	}
}
