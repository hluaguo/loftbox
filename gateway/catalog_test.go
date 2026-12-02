package gateway_test

import (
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
