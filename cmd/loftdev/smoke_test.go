package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"loftbox/gateway"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
)

func TestDeepSeekKeyFile(t *testing.T) {
	for _, tc := range []struct {
		name, source string
	}{
		{"plain", "DEEPSEEK_API_KEY=fixture-key\n"},
		{"quoted", "\n# local credentials\nexport DEEPSEEK_API_KEY = \"fixture-key\" # local only\nOTHER=ignored\n"},
		{"single quoted", "DEEPSEEK_API_KEY='fixture-key'\r\n"},
		{"inline comment", "DEEPSEEK_API_KEY=fixture-key # comment\n"},
		{"unrelated values", "OPENAI_API_KEY=other\n# DEEPSEEK_API_KEY=ignored\nDEEPSEEK_API_KEY=fixture-key\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			key, err := parseDeepSeekKey(strings.NewReader(tc.source))
			if err != nil {
				t.Fatal(err)
			}
			if !key.EqualString("fixture-key") {
				t.Fatal("read the wrong key")
			}
		})
	}
}

func TestDeepSeekKeyFileRejectsBadValuesWithoutEchoingThem(t *testing.T) {
	for _, source := range []string{
		"OPENAI_API_KEY=fixture-other",
		"DEEPSEEK_API_KEY=",
		"DEEPSEEK_API_KEY=''",
		"DEEPSEEK_API_KEY=fixture-key other",
		"DEEPSEEK_API_KEY=\"fixture-key",
		"DEEPSEEK_API_KEY=\"fixture-key\"other",
		"DEEPSEEK_API_KEY=fixture-key\nDEEPSEEK_API_KEY=fixture-other",
	} {
		key, err := parseDeepSeekKey(strings.NewReader(source))
		if err == nil || !key.IsZero() {
			t.Fatal("accepted invalid key file")
		}
		if strings.Contains(err.Error(), "fixture-") {
			t.Fatal("error exposed a key value")
		}
	}
}

func TestSmokeRequiresRepositoryKeyBeforeStarting(t *testing.T) {
	t.Setenv(deepSeekKeyName, "fixture-env-key")
	e := &env{root: t.TempDir(), stdout: io.Discard, stderr: io.Discard}
	err := runSmoke(t.Context(), e, nil)
	if err == nil || !strings.Contains(err.Error(), "create .dev.env") {
		t.Fatalf("missing file: %v", err)
	}
	if _, err := os.Stat(e.lab()); !os.IsNotExist(err) {
		t.Fatalf("smoke created the lab without a key: %v", err)
	}
	if err := os.WriteFile(filepath.Join(e.root, devEnvFile), []byte("DEEPSEEK_API_KEY=\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := runSmoke(t.Context(), e, nil); err == nil || !strings.Contains(err.Error(), "non-empty key") {
		t.Fatalf("empty key file: %v", err)
	}
	if slices.ContainsFunc(smokeEnvironment(t.TempDir()), func(s string) bool { return strings.HasPrefix(s, deepSeekKeyName+"=") }) {
		t.Fatal("provider credential inherited by the smoke client")
	}
	if err := runSmoke(t.Context(), e, []string{"--stub"}); err == nil || !strings.Contains(err.Error(), "agent lockfile") {
		t.Fatalf("stub smoke should proceed without reading the empty key file: %v", err)
	}
	if err := runSmoke(t.Context(), e, []string{"all"}); err == nil || !strings.Contains(err.Error(), "agent lockfile") {
		t.Fatalf("all offline smoke should not read the empty key file: %v", err)
	}
}

func TestSmokeStubArgs(t *testing.T) {
	for _, tc := range []struct {
		args []string
		stub bool
		ok   bool
	}{
		{nil, false, true},
		{[]string{"--stub"}, true, true},
		{[]string{"-stub"}, true, true},
		{[]string{"--real"}, false, false},
		{[]string{"--stub", "extra"}, false, false},
	} {
		stub, err := smokeStubArgs(tc.args)
		if stub != tc.stub || (err == nil) != tc.ok {
			t.Fatalf("smoke args %v: stub=%v err=%v", tc.args, stub, err)
		}
	}
}

func TestSmokeFixtureModelUsesCatalogPriceAtLoopback(t *testing.T) {
	url := addr.Loopback(12345).URL()
	model, err := fixtureSmokeModel(url)
	if err != nil {
		t.Fatal(err)
	}
	if model.ID != deepSeekModel || model.Provider != "deepseek" || model.API != gateway.Completions || model.BaseURL != url || model.Cost == nil {
		t.Fatal("fixture must replace only the upstream URL of the priced DeepSeek model")
	}
}

func TestDeepSeekSmokeUsesPinnedPricedModelAndHostOnlyKey(t *testing.T) {
	tc := deepSeekSmoke(secret.New([]byte("fixture-provider-key")))
	cfg := tc.config(t.TempDir(), addr.Loopback(12345), addr.Loopback(12346))
	if len(cfg.Providers) != 1 || cfg.Providers[0].Name != "deepseek" || cfg.Providers[0].Keyless || len(cfg.Providers[0].Models) != 0 {
		t.Fatal("smoke must use the DeepSeek provider from the embedded catalog, not the stub or a custom URL")
	}
	if !slices.Equal(cfg.Defaults.Models, []string{deepSeekModel}) || tc.requests != 5 || cfg.Defaults.BudgetUSD != 0.01 || cfg.Slots != 0 || tc.usageReport != "usage.json" {
		t.Fatal("expected a five-request, single-model loopback smoke test with usage reconciliation and a small budget")
	}
	catalog, err := gateway.EmbeddedPrices()
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(catalog.Models, func(m gateway.Model) bool {
		return m.ID == deepSeekModel && m.Provider == "deepseek" && m.API == gateway.Completions && m.BaseURL == "https://api.deepseek.com" && m.Cost != nil
	}) {
		t.Fatal("DeepSeek Flash is missing from the pinned prices")
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "fixture-provider-key") {
		t.Fatal("gateway configuration contains the provider credential")
	}
}

func TestDeepSeekSmokeRequiresRealMeteredRequests(t *testing.T) {
	tc := deepSeekSmoke(secret.New([]byte("fixture-provider-key")))
	good := gateway.Request{Provider: "deepseek", Model: deepSeekModel, Status: http.StatusOK, TokensIn: 30, TokensOut: 8, CostUSD: 0.00001}
	goodRows := []gateway.Request{good, good, good, good, good}
	if err := tc.validateRows(goodRows); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []gateway.Request{
		{Provider: "stub", Model: deepSeekModel, Status: http.StatusOK, TokensIn: 30, TokensOut: 8, CostUSD: 0.00001},
		{Provider: "deepseek", Model: "other", Status: http.StatusOK, TokensIn: 30, TokensOut: 8, CostUSD: 0.00001},
		{Provider: "deepseek", Model: deepSeekModel, Status: http.StatusUnauthorized},
		{Provider: "deepseek", Model: deepSeekModel, Status: http.StatusOK, CostUSD: 0.00001},
		{Provider: "deepseek", Model: deepSeekModel, Status: http.StatusOK, TokensIn: 30, TokensOut: 8},
	} {
		badRows := append(slices.Clone(goodRows[:4]), bad)
		if err := tc.validateRows(badRows); err == nil {
			t.Fatalf("accepted invalid request log row %+v", bad)
		}
	}
	if err := tc.validateRows(goodRows[:4]); err == nil {
		t.Fatal("accepted a missing request")
	}
}

func TestSmokeReconcilesClientAndGatewayUsage(t *testing.T) {
	rows := []gateway.Request{
		{TokensIn: 50, TokensOut: 10, CostUSD: 0.000027},
		{TokensIn: 22, TokensOut: 5, CacheRead: 40, CostUSD: 0.00001284},
	}
	metered := requestUsage(rows)
	client := e2eUsage{Input: 72, Output: 15, CacheRead: 40, CostUSD: 0.00003984}
	if err := reconcileUsage(client, metered); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []e2eUsage{
		{Input: 112, Output: 15, CostUSD: client.CostUSD},
		{Input: 72, Output: 14, CacheRead: 40, CostUSD: client.CostUSD},
		{Input: 72, Output: 15, CacheRead: 40, CostUSD: 0.00005},
		{},
	} {
		if err := reconcileUsage(bad, metered); err == nil {
			t.Fatalf("accepted inconsistent usage %+v", bad)
		}
	}
}
