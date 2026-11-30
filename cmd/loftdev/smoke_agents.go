package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"slices"
	"strings"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/shared/addr"
)

const agentSmokeManifestExpr = `let
  flake = ` + gitCheckoutFlake + `;
  host = flake.nixosConfigurations.example-google;
  agents = host.config.services.loftbox.guest.agents;
  profiles = builtins.mapAttrs (_: a: {
    package = toString a.package;
    inherit (a) command env userEnv label signInHosts;
  }) (builtins.intersectAttrs { claude = null; codex = null; } agents);
in host.pkgs.writeText "loftdev-agent-smoke.json" (builtins.toJSON profiles)`

const agentSmokeUsage = "smoke agents [--list-models] [--claude-model id] [--codex-model id]"

const (
	defaultSmokeClaudeModel = "claude-sonnet-4-5"
	defaultSmokeCodexModel  = "gpt-6.2-sol"
)

type agentSmokeSelection struct {
	claude     string
	codex      string
	listModels bool
}

type agentSmokeTarget struct {
	id, provider, label string
	api                 gateway.API
}

func (s agentSmokeSelection) targets() []agentSmokeTarget {
	return []agentSmokeTarget{
		{s.claude, "anthropic", "Claude Code", gateway.Messages},
		{s.codex, "openai", "Codex", gateway.Responses},
	}
}

func (t agentSmokeTarget) matches(model gateway.Model) bool {
	return model.Provider == t.provider && model.API == t.api
}

func parseAgentSmokeArgs(args []string) (agentSmokeSelection, error) {
	fs := flag.NewFlagSet("smoke agents", flag.ContinueOnError)
	var selected agentSmokeSelection
	fs.StringVar(&selected.claude, "claude-model", defaultSmokeClaudeModel, "pinned Anthropic Messages model id (fixture only)")
	fs.StringVar(&selected.codex, "codex-model", defaultSmokeCodexModel, "pinned OpenAI Responses model id (fixture only)")
	fs.BoolVar(&selected.listModels, "list-models", false, "list the priced model ids from the pinned catalog without starting agents")
	if err := fs.Parse(args); err != nil {
		return selected, err
	}
	if len(fs.Args()) != 0 {
		return selected, errors.New("usage: loftdev " + agentSmokeUsage)
	}
	return selected, nil
}

func agentSmokeModels(baseURL string, selected agentSmokeSelection) ([]gateway.Model, error) {
	prices, err := gateway.EmbeddedPrices()
	if err != nil {
		return nil, err
	}
	var out []gateway.Model
	for _, want := range selected.targets() {
		index := slices.IndexFunc(prices.Models, func(m gateway.Model) bool {
			return m.ID == want.id && want.matches(m)
		})
		if index < 0 {
			return nil, fmt.Errorf("agent smoke model %s is missing from the pinned %s catalog; use loftdev smoke agents --list-models", want.id, want.provider)
		}
		model := prices.Models[index]
		model.Provider = "stub"
		model.BaseURL = fixtureBaseURL(want.api, baseURL)
		out = append(out, model)
	}
	return out, nil
}

func listAgentSmokeModels(w io.Writer, selected agentSmokeSelection) error {
	prices, err := gateway.EmbeddedPrices()
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "Priced model catalog: %s (local fixture, not account availability)\n", prices.GeneratedFrom)
	for _, target := range selected.targets() {
		fmt.Fprintf(w, "%s (%s, %s):\n", target.label, target.provider, target.api)
		for _, model := range prices.Models {
			if !target.matches(model) {
				continue
			}
			label := model.ID
			if model.ID == target.id {
				label += " (selected)"
			}
			fmt.Fprintln(w, "  "+label)
		}
	}
	return nil
}

func runSmokeAgents(ctx context.Context, e *env, args []string) error {
	selected, err := parseAgentSmokeArgs(args)
	if err != nil {
		return err
	}
	if selected.listModels {
		return listAgentSmokeModels(e.stdout, selected)
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	return withFixture(ctx, stub.NewTextOnly().Handler(), func(bind addr.Bind) error {
		return runPackagedAgents(ctx, e, selected, bind)
	})
}

func runPackagedAgents(ctx context.Context, e *env, selected agentSmokeSelection, bind addr.Bind) error {
	models, err := agentSmokeModels(bind.URL(), selected)
	if err != nil {
		return err
	}
	if err := e.timed("Loftbox ACP user sign-in and vault fixtures", func() error {
		return e.run(ctx, e.root, "go", "test", "-p", "1", "-count=1", "-v", "./internal/guest/acp", "-run",
			"^(TestTerminalSignInRunsMethodAndReconnects|TestAuthenticateProbeStartsSession|TestURLElicitationDuringAuthenticate|TestAuthRequiredMarksAgentUntilSignIn|TestVaultGatesAgentAndUnlocks)$")
	}); err != nil {
		return err
	}
	if err := pnpmInstalled(ctx, e, "agent"); err != nil {
		return err
	}
	e.step("build the pinned Claude Code and Codex ACP profiles")
	raw, err := e.nixOutput(ctx, "build", "--max-jobs", "1", "--no-link", "--print-out-paths", "--impure", "--expr", agentSmokeManifestExpr)
	if err != nil {
		return err
	}
	manifest := strings.TrimSpace(string(raw))
	if manifest == "" || strings.Contains(manifest, "\n") {
		return errors.New("expected one packaged agent smoke manifest")
	}
	tc := gatewayE2ECase{
		provider: gateway.Provider{Name: "stub", Keyless: true, Models: models},
		script:   "e2e/third-party.ts", scriptArgs: []string{manifest},
		requests: 2, allowExtraRequests: true, budget: 1,
	}
	for _, m := range models {
		tc.models = append(tc.models, m.ID)
	}
	return e.timed(fmt.Sprintf("real ACP adapters through the text-only fixture gateway (%s, %s)", selected.claude, selected.codex), func() error {
		return tc.run(ctx, e)
	})
}
