package main

import (
	"bytes"
	"strings"
	"testing"

	"loftbox/gateway"
	"loftbox/internal/shared/addr"
)

func TestAgentSmokeSelectsLocalModelsForEachWireFormat(t *testing.T) {
	selected, err := parseAgentSmokeArgs(nil)
	if err != nil {
		t.Fatal(err)
	}
	bind := addr.Loopback(12345)
	models, err := agentSmokeModels(bind.URL(), selected)
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 2 || models[0].ID != "claude-sonnet-4-5" || models[0].API != gateway.Messages || models[0].BaseURL != bind.URL() ||
		models[1].ID != "gpt-6.2-sol" || models[1].API != gateway.Responses || models[1].BaseURL != bind.URL()+"/v1" {
		t.Fatal("expected the compatible model for each adapter, routed only to the local fixture")
	}
	for _, model := range models {
		if model.Provider != "stub" || model.Cost == nil {
			t.Fatal("agent smoke must use a priced local fixture")
		}
	}
	selected, err = parseAgentSmokeArgs([]string{"--codex-model", "gpt-6.2-astra"})
	if err != nil {
		t.Fatal(err)
	}
	models, err = agentSmokeModels(bind.URL(), selected)
	if err != nil || models[1].ID != "gpt-6.2-astra" {
		t.Fatalf("selected model: %v", err)
	}
	selected.codex = "claude-sonnet-4-5"
	if _, err := agentSmokeModels(bind.URL(), selected); err == nil {
		t.Fatal("accepted an incompatible model format")
	}
}

func TestAgentSmokeListsPricedModelsWithoutBootingAgents(t *testing.T) {
	var out bytes.Buffer
	e := &env{stdout: &out}
	if err := runSmokeAgents(t.Context(), e, []string{"--list-models"}); err != nil {
		t.Fatal(err)
	}
	list := out.String()
	prices, err := gateway.EmbeddedPrices()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{prices.GeneratedFrom, "Claude Code (anthropic, anthropic-messages):", "Codex (openai, openai-responses):", "claude-sonnet-4-5 (selected)", "gpt-6.2-sol (selected)", "gpt-6.2-astra"} {
		if !strings.Contains(list, want) {
			t.Fatalf("model list is missing %q", want)
		}
	}
	if strings.Contains(list, "deepseek-flash") {
		t.Fatal("model list includes a provider not used by these profiles")
	}
}
