package main

import (
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"loftbox/gateway"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

func TestDevDeepSeekModelServiceRequiresHostCredential(t *testing.T) {
	t.Setenv("CREDENTIALS_DIRECTORY", "")
	e := &env{stdout: io.Discard, stderr: io.Discard}
	if err := runDevDeepSeekModels(t.Context(), e, nil); err == nil || !strings.Contains(err.Error(), "boot service") {
		t.Fatalf("unexpected model service result: %v", err)
	}
}

func TestDevDeepSeekEnablesExistingDevKeysAndDefaults(t *testing.T) {
	ctx := t.Context()
	tc := deepSeekSmoke(secret.New([]byte("fixture-provider-key")))
	cfg := tc.config(t.TempDir(), addr.Loopback(0), addr.Loopback(0))
	stubs, err := stubModels(addr.Loopback(addr.StubProviderPort).URL())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Providers = append(cfg.Providers, gateway.Provider{Name: "stub", Keyless: true, Models: stubs})
	const stubModel = "stub-openai-completions"
	cfg.Defaults = gateway.Defaults{Models: []string{stubModel}, BudgetUSD: 3, HourlyLimitUSD: .75, BudgetReset: gateway.Monthly, RPM: 42}
	token, err := tc.writeSecrets(cfg)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := gateway.New(ctx, cfg, gateway.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	})
	client := httpx.Client(5 * time.Second)
	t.Cleanup(client.CloseIdleConnections)
	err = withFixture(ctx, gw.Control(), func(bind addr.Bind) error {
		ctl := devGatewayControl{base: bind.URL(), token: token, client: client}
		call := func(method, path string, in, out any) {
			t.Helper()
			if err := ctl.request(ctx, method, path, in, out); err != nil {
				t.Fatal(err)
			}
		}
		keyPath := func(id tenant.ID) string { return "/control/keys/" + id.String() }
		alice := tenant.Derive(devPortalURL+"/dex", "opaque-dex-alice-subject")
		bob := tenant.Derive(devPortalURL+"/dex", "opaque-dex-bob-subject")
		existing := tenant.Derive(devPortalURL+"/dex", "opaque-dex-admin-subject")
		before := map[tenant.ID]gateway.Key{}
		for _, id := range []tenant.ID{alice, bob, existing} {
			call(http.MethodPost, keyPath(id), nil, nil)
			call(http.MethodPatch, keyPath(id), map[string]any{"budgetUsd": 1.25, "hourlyLimitUsd": .10, "rpm": 9, "disabled": id == bob}, nil)
			var key gateway.Key
			call(http.MethodGet, keyPath(id), nil, &key)
			before[id] = key
		}
		var defaults gateway.Defaults
		call(http.MethodGet, "/control/defaults", nil, &defaults)
		if err := ctl.enableDeepSeek(ctx, defaults); err != nil {
			return err
		}
		var after gateway.Defaults
		call(http.MethodGet, "/control/defaults", nil, &after)
		expected := cfg.Defaults
		expected.Models = []string{deepSeekModel, stubModel}
		if !reflect.DeepEqual(after, expected) {
			t.Fatalf("defaults changed beyond the DeepSeek model: %+v", after)
		}
		if err := ctl.enableDeepSeek(ctx, after); err != nil {
			return err
		}
		for _, id := range []tenant.ID{alice, bob, existing} {
			var key gateway.Key
			call(http.MethodGet, keyPath(id), nil, &key)
			want := before[id]
			want.AllowedModels = append(want.AllowedModels, deepSeekModel)
			if !reflect.DeepEqual(key, want) {
				t.Fatalf("unexpected changes to key %s: %+v", id, key)
			}
		}
		carol := tenant.Derive(devPortalURL+"/dex", "dev-carol")
		call(http.MethodPost, keyPath(carol), nil, nil)
		for _, id := range []tenant.ID{alice, carol} {
			var modelList []struct {
				ID string `json:"id"`
			}
			call(http.MethodGet, keyPath(id)+"/models", nil, &modelList)
			var ids []string
			for _, model := range modelList {
				ids = append(ids, model.ID)
			}
			if !slices.Equal(ids, []string{deepSeekModel, stubModel}) {
				t.Fatalf("workspace %s model order: %v", id, ids)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
