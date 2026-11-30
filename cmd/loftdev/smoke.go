package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
)

const (
	deepSeekModel = "deepseek-flash"
	smokeUsage    = "smoke [deepseek [--stub]|--stub|gateway|oidc|all|agents [--list-models] [--claude-model id] [--codex-model id]]"
)

type e2eUsage struct {
	Input      int64   `json:"input"`
	Output     int64   `json:"output"`
	CacheRead  int64   `json:"cacheRead"`
	CacheWrite int64   `json:"cacheWrite"`
	CostUSD    float64 `json:"costUsd"`
}

func requestUsage(rows []gateway.Request) e2eUsage {
	var sum e2eUsage
	for _, row := range rows {
		sum.Input += row.TokensIn
		sum.Output += row.TokensOut
		sum.CacheRead += row.CacheRead
		sum.CacheWrite += row.CacheWrite
		sum.CostUSD += row.CostUSD
	}
	return sum
}

func reconcileUsage(client, gateway e2eUsage) error {
	if client.Input != gateway.Input || client.Output != gateway.Output || client.CacheRead != gateway.CacheRead || client.CacheWrite != gateway.CacheWrite ||
		math.IsNaN(client.CostUSD) || math.Abs(client.CostUSD-gateway.CostUSD) > 1e-9 {
		return fmt.Errorf("smoke usage mismatch: client %+v, gateway %+v", client, gateway)
	}
	return nil
}

func deepSeekSmoke(key secret.Value) gatewayE2ECase {
	return gatewayE2ECase{
		provider:    gateway.Provider{Name: "deepseek"},
		key:         key,
		models:      []string{deepSeekModel},
		script:      "e2e/deepseek.ts",
		requests:    5,
		budget:      0.01,
		usageReport: "usage.json",
	}
}

func smokeStubArgs(args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	if len(args) == 1 && (args[0] == "--stub" || args[0] == "-stub") {
		return true, nil
	}
	return false, errors.New("usage: loftdev " + smokeUsage)
}

func fixtureSmokeModel(baseURL string) (gateway.Model, error) {
	catalog, err := gateway.EmbeddedPrices()
	if err != nil {
		return gateway.Model{}, err
	}
	index := slices.IndexFunc(catalog.Models, func(m gateway.Model) bool {
		return m.ID == deepSeekModel && m.Provider == "deepseek" && m.API == gateway.Completions
	})
	if index < 0 {
		return gateway.Model{}, errors.New("DeepSeek Flash is missing from the pinned prices")
	}
	model := catalog.Models[index]
	model.BaseURL = baseURL
	return model, nil
}

func runSmokeFixture(ctx context.Context, e *env) error {
	key, err := secret.Generate(32)
	if err != nil {
		return err
	}
	return e.timed("DeepSeek-compatible fixture smoke (no paid requests)", func() error {
		return withFixture(ctx, stub.NewDeepSeekSmoke(key), func(bind addr.Bind) error {
			model, err := fixtureSmokeModel(bind.URL())
			if err != nil {
				return err
			}
			tc := deepSeekSmoke(key)
			tc.provider.Models = []gateway.Model{model}
			return tc.run(ctx, e)
		})
	})
}

func runSmoke(ctx context.Context, e *env, args []string) error {
	if len(args) > 0 {
		switch args[0] {
		case "deepseek":
			return runSmokeDeepSeek(ctx, e, args[1:])
		case "all", "gateway":
			if len(args) != 1 {
				return fmt.Errorf("usage: loftdev smoke %s", args[0])
			}
			if err := prepareModelSmoke(ctx, e); err != nil {
				return err
			}
			if err := runSmokeGateway(ctx, e); err != nil {
				return err
			}
			if args[0] == "gateway" {
				return nil
			}
			if err := runSmokeFixture(ctx, e); err != nil {
				return err
			}
			if err := runSmokeOIDC(ctx, e); err != nil {
				return err
			}
			return runSmokeAgents(ctx, e, nil)
		case "oidc":
			if len(args) != 1 {
				return errors.New("usage: loftdev smoke oidc")
			}
			return runSmokeOIDC(ctx, e)
		case "agents":
			return runSmokeAgents(ctx, e, args[1:])
		}
	}
	return runSmokeDeepSeek(ctx, e, args)
}

func prepareModelSmoke(ctx context.Context, e *env) error {
	if err := e.needRoot(); err != nil {
		return err
	}
	if err := checkPricesPin(e); err != nil {
		return err
	}
	return pnpmInstalled(ctx, e, "agent")
}

func runSmokeGateway(ctx context.Context, e *env) error {
	return e.timed("gateway end to end (pi-ai through the gateway, all served formats)", func() error {
		return gatewayE2E(ctx, e)
	})
}

func runSmokeDeepSeek(ctx context.Context, e *env, args []string) error {
	stub, err := smokeStubArgs(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	var key secret.Value
	if !stub {
		key, err = readDeepSeekKey(e.root)
		if err != nil {
			return err
		}
	}
	if err := prepareModelSmoke(ctx, e); err != nil {
		return err
	}
	if stub {
		return runSmokeFixture(ctx, e)
	}
	return e.timed(fmt.Sprintf("live DeepSeek smoke (%s, five streamed requests)", deepSeekModel), func() error {
		return deepSeekSmoke(key).run(ctx, e)
	})
}

func runSmokeOIDC(ctx context.Context, e *env) error {
	if err := e.needRoot(); err != nil {
		return err
	}
	return e.timed("OIDC provider round trips (local signed identity fixtures)", func() error {
		return e.run(ctx, e.root, "go", "test", "-p", "1", "-count=1", "-v", "./internal/host/portal", "-run", "^(TestOIDCProviderRoundTrips|TestAdmission|TestSignInProvisionsAndForwardAuthRoutes|TestSignInFailuresRedirectToThePage|TestSignInDiscoveryFailureRedirects)$")
	})
}
