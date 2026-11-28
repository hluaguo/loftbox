package gateway_test

import (
	"math"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"loftbox/gateway"
)

func TestGeneratePricesKeepsOnlyServedPricedChatModels(t *testing.T) {
	data := fstest.MapFS{
		".manifest.json": {Data: []byte(`{"schemaVersion":6}`)},
		"anthropic.json": {Data: []byte(`{"anthropic-messages":{"chat:claude-x":{"type":"chat","id":"claude-x","api":"anthropic-messages","provider":"anthropic","baseUrl":"https://api.anthropic.com","cost":{"input":3,"output":15,"cacheRead":0.3,"cacheWrite":3.75},"contextWindow":200000,"maxTokens":64000,"compat":{}}}}`)},
		"openai.json": {Data: []byte(`{
			"openai-responses":{"chat:gpt-x":{"type":"chat","id":"gpt-x","api":"openai-responses","provider":"openai","baseUrl":"https://api.openai.com/v1","cost":{"input":1,"output":2,"cacheRead":0.1,"cacheWrite":0,"tiers":[{"inputTokensAbove":272000,"input":2,"output":4,"cacheRead":0.2,"cacheWrite":0}]},"contextWindow":400000,"maxTokens":128000},
			                    "classifier:gpt-c":{"type":"classifier","id":"gpt-c","api":"openai-responses","provider":"openai","baseUrl":"https://api.openai.com/v1","cost":{"input":1,"output":0,"cacheRead":0,"cacheWrite":0}}},
			"openai-decisions":{"chat:gpt-d":{"type":"chat","id":"gpt-d","api":"openai-decisions","provider":"openai","baseUrl":"https://api.openai.com/v1","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0}}}}`)},
		"google.json": {Data: []byte(`{"google-generative-ai":{"chat:gem":{"type":"chat","id":"gem","api":"google-generative-ai","provider":"google","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0}}}}`)},
	}
	out, err := gateway.GeneratePrices(data, "9.9.9")
	if err != nil {
		t.Fatal(err)
	}
	p, err := gateway.LoadPrices(out)
	if err != nil {
		t.Fatal(err)
	}
	if p.GeneratedFrom != "@earendil-works/pi-ai@9.9.9" || len(p.Models) != 2 || p.Models[0].ID != "claude-x" || p.Models[1].ID != "gpt-x" {
		t.Fatalf("generated %s", out)
	}
	if !strings.Contains(string(out), `"inputTokensAbove": 272000`) {
		t.Fatal("tiers dropped")
	}
}

func TestEmbeddedPricesLoad(t *testing.T) {
	p, err := gateway.EmbeddedPrices()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(p.GeneratedFrom, "@earendil-works/pi-ai@") || len(p.Models) < 100 {
		t.Fatalf("embedded prices from %q with %d models", p.GeneratedFrom, len(p.Models))
	}
	seen := map[string]bool{}
	for _, m := range p.Models {
		key := m.Provider + "/" + m.ID
		if seen[key] {
			t.Fatalf("duplicate %s", key)
		}
		seen[key] = true
	}
}

func TestCostTiers(t *testing.T) {
	c := gateway.Cost{Input: 1, Output: 2, CacheRead: 0.5, Tiers: []gateway.Tier{{InputTokensAbove: 1000, Input: 10, Output: 20, CacheRead: 5}}}
	if got := c.USD(gateway.Usage{In: 500, Out: 100, CacheRead: 400}); got != (500*1+100*2+400*0.5)/1e6 {
		t.Fatalf("base tier %v", got)
	}
	if got := c.USD(gateway.Usage{In: 800, Out: 100, CacheRead: 400}); got != (800*10+100*20+400*5)/1e6 {
		t.Fatalf("upper tier %v", got)
	}
}

func TestLoadPricesRejectsBadModels(t *testing.T) {
	for _, body := range []string{
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"google-generative-ai","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"ftp://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x"}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":-1,"output":1,"cacheRead":0,"cacheWrite":0}}]}`,
		`{"generatedFrom":"x","models":[],"extra":1}`,
	} {
		if _, err := gateway.LoadPrices([]byte(body)); err == nil {
			t.Errorf("accepted %s", body)
		}
	}
}

func TestLoadPricesRejectsBadTiers(t *testing.T) {
	for _, body := range []string{
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"tiers":[{"inputTokensAbove":10,"input":-1,"output":1,"cacheRead":0,"cacheWrite":0}]}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"tiers":[{"inputTokensAbove":10,"input":1,"output":-1,"cacheRead":0,"cacheWrite":0}]}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"tiers":[{"inputTokensAbove":272000,"input":2,"output":2,"cacheRead":0,"cacheWrite":0},{"inputTokensAbove":10,"input":1,"output":1,"cacheRead":0,"cacheWrite":0}]}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"tiers":[{"inputTokensAbove":10,"input":1,"output":1,"cacheRead":0,"cacheWrite":0},{"inputTokensAbove":10,"input":2,"output":2,"cacheRead":0,"cacheWrite":0}]}}]}`,
		`{"generatedFrom":"x","models":[{"id":"a","provider":"p","api":"openai-completions","baseUrl":"https://x","cost":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"tiers":[{"inputTokensAbove":-1,"input":1,"output":1,"cacheRead":0,"cacheWrite":0}]}}]}`,
	} {
		if _, err := gateway.LoadPrices([]byte(body)); err == nil {
			t.Errorf("accepted %s", body)
		}
	}
}

func TestPriceEditAppliesToTheNextRequest(t *testing.T) {
	h := newHarness(t)
	key := h.key(alice)
	f := formats[0]
	priceOf := func(baseURL string, tiers []any) map[string]any {
		cost := map[string]any{"input": 1, "output": 2, "cacheRead": 0.1, "cacheWrite": 1.25}
		if tiers != nil {
			cost["tiers"] = tiers
		}
		return map[string]any{"provider": "stub", "api": "openai-completions", "baseUrl": baseURL, "cost": cost, "contextWindow": 1000, "maxTokens": 100}
	}
	for _, bad := range [][]any{
		{map[string]any{"inputTokensAbove": 0, "input": -1000, "output": -1000, "cacheRead": -1000, "cacheWrite": -1000}},
		{map[string]any{"inputTokensAbove": 272000, "input": 2, "output": 2, "cacheRead": 0, "cacheWrite": 0}, map[string]any{"inputTokensAbove": 10, "input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0}},
	} {
		resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, priceOf(h.upstream+"/v1", bad))
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("accepted tiers %v: %d %s", bad, resp.StatusCode, body)
		}
	}
	if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != http.StatusOK {
		t.Fatalf("request under the configured price: %d %s", resp.StatusCode, body)
	}
	before := h.requests(alice)
	if len(before) != 1 {
		t.Fatalf("recorded %d requests before the edit", len(before))
	}
	good := []any{map[string]any{"inputTokensAbove": 0, "input": 2, "output": 4, "cacheRead": 0.2, "cacheWrite": 2.5}}
	if resp, body := h.do(h.control, "PUT", "/control/prices/stub-completions", h.admin, priceOf(h.upstream+"/v1", good)); resp.StatusCode != http.StatusOK {
		t.Fatalf("price edit: %d %s", resp.StatusCode, body)
	}
	if resp, body := h.do(h.inference, "POST", f.path, key, f.first(f.model, false)); resp.StatusCode != http.StatusOK {
		t.Fatalf("request after the edit: %d %s", resp.StatusCode, body)
	}
	rows := h.requests(alice)
	if len(rows) != 2 {
		t.Fatalf("recorded %d requests", len(rows))
	}
	got := before[0]
	for _, row := range rows {
		if row.ID != before[0].ID {
			got = row
		}
	}
	want := (float64(got.TokensIn)*2 + float64(got.TokensOut)*4 + float64(got.CacheRead)*0.2 + float64(got.CacheWrite)*2.5) / 1e6
	if math.Abs(got.CostUSD-want) > 1e-12 {
		t.Fatalf("the edited price did not apply to the next request: cost %v want %v (%+v)", got.CostUSD, want, got)
	}
	if got.CostUSD <= before[0].CostUSD {
		t.Fatalf("the edited price did not raise the cost: %v then %v", before[0].CostUSD, got.CostUSD)
	}
}

func TestCatalogIgnoresABadPriceOverride(t *testing.T) {
	for _, c := range []struct {
		name     string
		format   format
		override gateway.Model
	}{
		{"negative tier", formats[0], gateway.Model{ID: "stub-completions", Provider: "stub", API: gateway.Completions,
			Cost: &gateway.Cost{Input: 1, Output: 2, CacheRead: 0.1, CacheWrite: 1.25,
				Tiers: []gateway.Tier{{InputTokensAbove: 0, Input: -1000, Output: -1000, CacheRead: -1000, CacheWrite: -1000}}}}},
		{"no cost", formats[1], gateway.Model{ID: "stub-responses", Provider: "stub", API: gateway.Responses}},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := newHarness(t)
			key := h.key(alice)
			c.override.BaseURL = h.upstream + "/v1"
			store, err := gateway.OpenStore(t.Context(), h.db)
			if err != nil {
				t.Fatal(err)
			}
			if err := store.PutPrice(t.Context(), c.override); err != nil {
				t.Fatalf("seed %s: %v", c.override.ID, err)
			}
			store.Close()
			if resp, body := h.do(h.control, "DELETE", "/control/prices/absent", h.admin, nil); resp.StatusCode != http.StatusNoContent {
				t.Fatalf("rebuild the catalog: %d %s", resp.StatusCode, body)
			}
			if resp, body := h.do(h.inference, "POST", c.format.path, key, c.format.first(c.format.model, false)); resp.StatusCode != http.StatusOK {
				t.Fatalf("%s: %d %s", c.format.model, resp.StatusCode, body)
			}
			reqs := h.requests(alice)
			if len(reqs) != 1 {
				t.Fatalf("recorded %d requests", len(reqs))
			}
			got := reqs[0]
			want := (float64(got.TokensIn)*1 + float64(got.TokensOut)*2 + float64(got.CacheRead)*0.1 + float64(got.CacheWrite)*1.25) / 1e6
			if math.Abs(got.CostUSD-want) > 1e-12 {
				t.Fatalf("%s billed %v, want the built-in rate %v: %+v", got.Model, got.CostUSD, want, got)
			}
			if logs := h.logs.String(); !strings.Contains(logs, "ignoring invalid price override") || !strings.Contains(logs, c.override.ID) {
				t.Fatalf("no warning naming %s:\n%s", c.override.ID, logs)
			}
		})
	}
}
