package gateway_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"loftbox/gateway"
)

func TestRequestLogSince(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	f := formats[0]
	for range 2 {
		if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != http.StatusOK {
			t.Fatalf("inference: %d %s", resp.StatusCode, body)
		}
		h.clock.Advance(time.Hour)
	}
	all := h.requests(alice)
	if len(all) != 2 {
		t.Fatalf("recorded %d requests, want 2", len(all))
	}
	newest := all[0].TS
	since := h.clock.Now().Add(-90 * time.Minute).Unix()
	resp, body := h.do(h.control, "GET", "/control/requests?since="+strconv.FormatInt(since, 10), h.admin, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("requests since: %d %s", resp.StatusCode, body)
	}
	var kept []gateway.Request
	if err := json.Unmarshal(body, &kept); err != nil {
		t.Fatalf("decode: %v %s", err, body)
	}
	if len(kept) != 1 || !kept[0].TS.Equal(newest) {
		t.Fatalf("since kept %+v, want only the request at %s", kept, newest)
	}
	if resp, body := h.do(h.control, "GET", "/control/requests", h.admin, nil); resp.StatusCode != http.StatusOK || !strings.Contains(string(body), newest.Format(time.RFC3339Nano)) {
		t.Fatalf("requests without since: %d %s", resp.StatusCode, body)
	}
	for _, raw := range []string{"abc", "-1"} {
		resp, body := h.do(h.control, "GET", "/control/requests?since="+raw, h.admin, nil)
		if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "since must be unix seconds") {
			t.Fatalf("since=%s: %d %s", raw, resp.StatusCode, body)
		}
	}
}

func TestRequestLogSinceBeyondMilliseconds(t *testing.T) {
	h := newHarness(t)
	if resp, body := h.do(h.inference, "POST", "/v1/chat/completions", h.key(alice), map[string]any{"model": "stub-completions", "messages": []any{map[string]any{"role": "user", "content": "hi"}}}); resp.StatusCode != http.StatusOK {
		t.Fatalf("inference: %d %s", resp.StatusCode, body)
	}
	for _, raw := range []string{"9223372036854775807", "9223372036854776"} {
		resp, body := h.do(h.control, "GET", "/control/requests?since="+raw, h.admin, nil)
		if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "since must be unix seconds") {
			t.Fatalf("since=%s: %d %s", raw, resp.StatusCode, body)
		}
	}
	resp, body := h.do(h.control, "GET", "/control/requests?since=9223372036854775", h.admin, nil)
	var kept []gateway.Request
	if err := json.Unmarshal(body, &kept); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("since at the millisecond limit: %d %s %v", resp.StatusCode, body, err)
	}
	if len(kept) != 0 {
		t.Fatalf("a since after every row returned %d rows: %s", len(kept), body)
	}
}

func TestDefaultsRefuseAnUnpricedHostedTool(t *testing.T) {
	h := newHarness(t)
	_, before := h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	defaults := func(tools []string) map[string]any {
		return map[string]any{"models": []string{"stub-completions"}, "allowedHostedTools": tools, "budgetUsd": 10.0, "hourlyLimitUsd": 0.0, "budgetReset": "monthly", "rpm": 600}
	}
	resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"web_search"}))
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "requires a price") {
		t.Fatalf("an unpriced default hosted tool: %d %s", resp.StatusCode, body)
	}
	if _, after := h.do(h.control, "GET", "/control/defaults", h.admin, nil); string(after) != string(before) {
		t.Fatalf("a refused default changed the stored defaults:\nwas %s\nnow %s", before, after)
	}
	if resp, body := h.do(h.control, "PUT", "/control/hosted-tools/web_search", h.admin, map[string]any{"priceUsd": 0.02}); resp.StatusCode != http.StatusOK {
		t.Fatalf("price the tool: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"web_search"})); resp.StatusCode != http.StatusOK {
		t.Fatalf("a priced default hosted tool: %d %s", resp.StatusCode, body)
	}
	resp, body = h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"allowedHostedTools":["web_search"]`) {
		t.Fatalf("priced default hosted tool not stored: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, defaults([]string{"code_execution"})); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("an unpriced default after a priced one: %d %s", resp.StatusCode, body)
	}
}

func TestDefaultModelsMustBePriced(t *testing.T) {
	h := newHarness(t, func(cfg *gateway.Config) {
		cfg.Defaults.Models = []string{"stub-completions"}
	})
	_, before := h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	var d gateway.Defaults
	if err := json.Unmarshal(before, &d); err != nil {
		t.Fatal(err)
	}
	d.Models = []string{"stub-completions", "stub-unpriced"}
	resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, d)
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "not served with a price") {
		t.Fatalf("unpriced default model: %d %s", resp.StatusCode, body)
	}
	if _, after := h.do(h.control, "GET", "/control/defaults", h.admin, nil); string(after) != string(before) {
		t.Fatalf("refused setting changed defaults: %s", after)
	}
	d.Models = []string{"stub-completions", "stub-responses", "stub-completions"}
	resp, body = h.do(h.control, "PUT", "/control/defaults", h.admin, d)
	if err := json.Unmarshal(body, &d); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(d.Models, []string{"stub-completions", "stub-responses"}) {
		t.Fatalf("priced defaults: %d %s %v", resp.StatusCode, body, err)
	}
}

func TestRemovingModelPriceRetiresUnavailableEntitlement(t *testing.T) {
	h := newHarness(t)
	h.key(alice)
	path := "/control/keys/" + string(alice)
	model := gateway.Model{Provider: "stub", API: gateway.Completions, BaseURL: h.upstream + "/v1", Cost: &gateway.Cost{Input: 1, Output: 2}}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-unpriced", h.admin, model); resp.StatusCode != http.StatusOK {
		t.Fatalf("price: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PATCH", path, h.admin, map[string]any{"allowedModels": []string{"stub-completions", "stub-unpriced"}}); resp.StatusCode != http.StatusOK {
		t.Fatalf("entitle: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "DELETE", "/control/prices/stub-unpriced", h.admin, nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("remove price: %d %s", resp.StatusCode, body)
	}
	resp, body := h.do(h.control, "GET", path, h.admin, nil)
	var k gateway.Key
	if err := json.Unmarshal(body, &k); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(k.AllowedModels, []string{"stub-completions"}) {
		t.Fatalf("entitlements after retirement: %d %s %v", resp.StatusCode, body, err)
	}
	_, body = h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	var d gateway.Defaults
	if err := json.Unmarshal(body, &d); err != nil || slices.Contains(d.Models, "stub-unpriced") {
		t.Fatalf("defaults after retirement: %s %v", body, err)
	}
	if resp, body := h.do(h.control, "PATCH", path, h.admin, map[string]any{"allowedModels": append(k.AllowedModels, "stub-responses")}); resp.StatusCode != http.StatusOK {
		t.Fatalf("edit remaining entitlements: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, model); resp.StatusCode != http.StatusOK {
		t.Fatalf("override: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "DELETE", "/control/prices/stub-completions", h.admin, nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("remove override: %d %s", resp.StatusCode, body)
	}
	_, body = h.do(h.control, "GET", path, h.admin, nil)
	if err := json.Unmarshal(body, &k); err != nil || !slices.Contains(k.AllowedModels, "stub-completions") {
		t.Fatalf("fallback-priced model was retired: %s %v", body, err)
	}
}

func TestRemovingHostedToolPriceClearsEntitlements(t *testing.T) {
	h := newHarness(t, func(cfg *gateway.Config) {
		cfg.ToolPrices = map[gateway.HostedTool]float64{gateway.ToolWebSearch: 0.02, gateway.ToolWebFetch: 0.03}
		cfg.Defaults.AllowedHostedTools = []gateway.HostedTool{gateway.ToolWebSearch, gateway.ToolWebFetch}
	})
	h.key(alice)
	if resp, body := h.do(h.control, "DELETE", "/control/hosted-tools/web_search", h.admin, nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("remove price: %d %s", resp.StatusCode, body)
	}
	resp, body := h.do(h.control, "GET", "/control/defaults", h.admin, nil)
	var d gateway.Defaults
	if err := json.Unmarshal(body, &d); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(d.AllowedHostedTools, []gateway.HostedTool{gateway.ToolWebFetch}) {
		t.Fatalf("defaults after removal: %d %s %v", resp.StatusCode, body, err)
	}
	d.BudgetUSD = 15
	if resp, body := h.do(h.control, "PUT", "/control/defaults", h.admin, d); resp.StatusCode != http.StatusOK {
		t.Fatalf("edit default budget: %d %s", resp.StatusCode, body)
	}
	resp, body = h.do(h.control, "GET", "/control/keys/"+string(alice), h.admin, nil)
	var k gateway.Key
	if err := json.Unmarshal(body, &k); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(k.AllowedHostedTools, []gateway.HostedTool{gateway.ToolWebFetch}) {
		t.Fatalf("key after removal: %d %s %v", resp.StatusCode, body, err)
	}
}

func TestEgressControlKeepsUniqueRules(t *testing.T) {
	duplicate := gateway.EgressRule{Host: "example.test", Action: "allow"}
	other := gateway.EgressRule{Host: "docs.example.test", Action: "allow"}
	h := newHarness(t, func(cfg *gateway.Config) {
		cfg.Egress.Rules = []gateway.EgressRule{duplicate, duplicate, other}
	})
	resp, body := h.do(h.control, "GET", "/control/egress", h.admin, nil)
	var policy gateway.EgressPolicy
	if err := json.Unmarshal(body, &policy); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(policy.Rules, []gateway.EgressRule{duplicate, other}) {
		t.Fatalf("normalized rules: %d %s %v", resp.StatusCode, body, err)
	}
	policy.Rules = []gateway.EgressRule{other, other, duplicate}
	resp, body = h.do(h.control, "PUT", "/control/egress", h.admin, policy)
	if err := json.Unmarshal(body, &policy); err != nil || resp.StatusCode != http.StatusOK || !slices.Equal(policy.Rules, []gateway.EgressRule{other, duplicate}) {
		t.Fatalf("saved rules: %d %s %v", resp.StatusCode, body, err)
	}
}

func TestKeyPolicyEditPreservesRecordedSpend(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	f := formats[0]
	if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != http.StatusOK {
		t.Fatalf("request: %d %s", resp.StatusCode, body)
	}
	path := "/control/keys/" + string(alice)
	_, body := h.do(h.control, "GET", path, h.admin, nil)
	var before gateway.Key
	if err := json.Unmarshal(body, &before); err != nil || before.SpentUSD <= 0 {
		t.Fatalf("recorded spend: %s %v", body, err)
	}
	resp, body := h.do(h.control, "PATCH", path, h.admin, map[string]any{"budgetUsd": 20})
	var after gateway.Key
	if err := json.Unmarshal(body, &after); err != nil || resp.StatusCode != http.StatusOK || after.BudgetUSD != 20 || after.SpentUSD != before.SpentUSD || !after.PeriodStart.Equal(before.PeriodStart) {
		t.Fatalf("policy update: %d %s %v", resp.StatusCode, body, err)
	}
	resp, body = h.do(h.control, "PATCH", path, h.admin, map[string]any{"resetSpend": true})
	if err := json.Unmarshal(body, &after); err != nil || resp.StatusCode != http.StatusOK || after.BudgetUSD != 20 || after.SpentUSD != 0 {
		t.Fatalf("explicit reset: %d %s %v", resp.StatusCode, body, err)
	}
}

func TestEmptyModelEntitlementsAreArrays(t *testing.T) {
	h := newHarness(t, func(cfg *gateway.Config) {
		cfg.Defaults.Models = nil
	})
	h.key(alice)
	if resp, body := h.do(h.control, "GET", "/control/defaults", h.admin, nil); resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"models":[]`) {
		t.Fatalf("empty defaults: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.control, "GET", "/control/keys/"+string(alice), h.admin, nil); resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"allowedModels":[]`) {
		t.Fatalf("empty tenant models: %d %s", resp.StatusCode, body)
	}
}
