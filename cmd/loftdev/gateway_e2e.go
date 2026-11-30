package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"time"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

const e2eTenant = "t_phe7zarl2uxaqmot"

type gatewayE2ECase struct {
	provider           gateway.Provider
	key                secret.Value
	models             []string
	script             string
	scriptArgs         []string
	requests           int
	allowExtraRequests bool
	budget             float64
	usageReport        string
}

func control(ctx context.Context, client *http.Client, token secret.Value, method, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, nil)
	if err != nil {
		return nil, err
	}
	token.SetHeader(req.Header, "Authorization", "Bearer ")
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", method, url, err)
	}
	defer resp.Body.Close()
	var body bytes.Buffer
	if _, err := body.ReadFrom(resp.Body); err != nil {
		return nil, fmt.Errorf("%s %s: %w", method, url, err)
	}
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("%s %s: HTTP %d", method, url, resp.StatusCode)
	}
	return body.Bytes(), nil
}

func gatewayE2E(ctx context.Context, e *env) error {
	return withFixture(ctx, stub.New().Handler(), func(bind addr.Bind) error {
		models, err := stubModels(bind.URL())
		if err != nil {
			return err
		}
		tc := gatewayE2ECase{
			provider: gateway.Provider{Name: "stub", Keyless: true, Models: models},
			script:   "e2e/gateway.ts", requests: 9, budget: 5,
		}
		for _, model := range models {
			tc.models = append(tc.models, model.ID)
		}
		return tc.run(ctx, e)
	})
}

func (tc gatewayE2ECase) config(dir string, controlAddr, inference addr.Bind) gateway.Config {
	secrets := filepath.Join(dir, "secrets")
	return gateway.Config{
		DB: filepath.Join(dir, "gateway.db"), Control: controlAddr.String(), InferenceLoopback: inference.String(),
		SecretsDir: secrets, AdminTokenFile: filepath.Join(secrets, "gateway-admin.token"), EgressTokenFile: filepath.Join(secrets, "egress-policy.token"),
		GuestURL: inference.URL(), Providers: []gateway.Provider{tc.provider},
		Defaults: gateway.Defaults{Models: tc.models, BudgetUSD: tc.budget, BudgetReset: gateway.Monthly, RPM: 600},
		Egress:   gateway.EgressPolicy{Mode: gateway.Denylist},
	}
}

func (tc gatewayE2ECase) writeSecrets(cfg gateway.Config) (secret.Value, error) {
	if err := os.Mkdir(cfg.SecretsDir, 0o700); err != nil {
		return secret.Value{}, fmt.Errorf("smoke secrets directory: %w", err)
	}
	admin, err := secret.Generate(32)
	if err != nil {
		return secret.Value{}, err
	}
	egress, err := secret.Generate(32)
	if err != nil {
		return secret.Value{}, err
	}
	for path, value := range map[string]secret.Value{cfg.AdminTokenFile: admin, cfg.EgressTokenFile: egress} {
		if err := value.WriteFile(path, 0o600); err != nil {
			return secret.Value{}, fmt.Errorf("write smoke gateway credential: %w", err)
		}
	}
	if !tc.key.IsZero() {
		if err := tc.key.WriteFile(filepath.Join(cfg.SecretsDir, "provider-"+tc.provider.Name), 0o600); err != nil {
			return secret.Value{}, fmt.Errorf("write provider credential: %w", err)
		}
	}
	return admin, nil
}

func (tc gatewayE2ECase) run(ctx context.Context, e *env) error {
	return withSmokeDir(e, func(dir string) error {
		return tc.runInDir(ctx, e, dir)
	})
}

func (tc gatewayE2ECase) runInDir(ctx context.Context, e *env, dir string) (err error) {
	controlLn, controlAddr, err := smokeListener(ctx)
	if err != nil {
		return err
	}
	defer controlLn.Close()
	inferenceLn, inferenceAddr, err := smokeListener(ctx)
	if err != nil {
		return err
	}
	defer inferenceLn.Close()
	cfg := tc.config(dir, controlAddr, inferenceAddr)
	token, err := tc.writeSecrets(cfg)
	if err != nil {
		return err
	}
	gw, err := gateway.New(ctx, cfg, gateway.Options{})
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, gw.Close()) }()
	stopControl := serveSmoke(ctx, controlLn, gw.Control())
	defer func() { err = errors.Join(err, stopControl()) }()
	stopInference := serveSmoke(ctx, inferenceLn, gw.Inference())
	defer func() { err = errors.Join(err, stopInference()) }()
	client := httpx.Client(30 * time.Second)
	defer client.CloseIdleConnections()
	base := controlAddr.URL()
	guestDir := filepath.Join(dir, "guest")
	if err := writeGuestConfig(ctx, client, token, base, guestDir); err != nil {
		return err
	}
	node := e.cmd(ctx, filepath.Join(e.root, "agent"), "node", append([]string{"--disable-warning=ExperimentalWarning", tc.script}, tc.scriptArgs...)...)
	node.Env = smokeEnvironment(guestDir)
	node.Cancel = func() error { return node.Process.Signal(syscall.SIGTERM) }
	node.WaitDelay = 5 * time.Second
	nodeErr := node.Run()
	want := tc.requests
	if nodeErr != nil {
		want = 0
	}
	rows, err := waitRequestRows(ctx, client, token, base, want)
	if nodeErr != nil {
		for _, row := range rows {
			fmt.Fprintf(e.stderr, "%s: gateway recorded HTTP %d\n", row.Model, row.Status)
		}
		return fmt.Errorf("agent e2e: %w", nodeErr)
	}
	if err != nil {
		return err
	}
	if err := tc.validateRows(rows); err != nil {
		return err
	}
	usage := requestUsage(rows)
	if tc.usageReport != "" {
		raw, err := os.ReadFile(filepath.Join(guestDir, tc.usageReport))
		if err != nil {
			return fmt.Errorf("read client usage report: %w", err)
		}
		var clientUsage e2eUsage
		if err := json.Unmarshal(raw, &clientUsage); err != nil {
			return fmt.Errorf("decode client usage report: %w", err)
		}
		if err := reconcileUsage(clientUsage, usage); err != nil {
			return err
		}
		fmt.Fprintln(e.stdout, "usage reconciliation: pi-ai, ACP agent and gateway agree")
	}
	fmt.Fprintf(e.stdout, "request log: %d priced requests, %d input tokens (%d cached), %d output tokens, $%.6f\n", len(rows), usage.Input+usage.CacheRead+usage.CacheWrite, usage.CacheRead, usage.Output, usage.CostUSD)
	return nil
}

func writeGuestConfig(ctx context.Context, client *http.Client, token secret.Value, base, dir string) error {
	if err := os.Mkdir(dir, 0o700); err != nil {
		return fmt.Errorf("guest dir: %w", err)
	}
	for _, name := range []string{"home", "tmp"} {
		if err := os.Mkdir(filepath.Join(dir, name), 0o700); err != nil {
			return fmt.Errorf("smoke client directory: %w", err)
		}
	}
	keyURL := base + "/control/keys/" + e2eTenant
	key, err := control(ctx, client, token, http.MethodPost, keyURL)
	if err != nil {
		return err
	}
	value, err := secret.Read(bytes.NewReader(key), 4096)
	if err != nil {
		return err
	}
	if err := value.WriteFile(filepath.Join(dir, "key.txt"), 0o600); err != nil {
		return fmt.Errorf("key file: %w", err)
	}
	entitled, err := control(ctx, client, token, http.MethodGet, keyURL+"/models")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "models.json"), entitled, 0o600); err != nil {
		return fmt.Errorf("models file: %w", err)
	}
	return nil
}

func waitRequestRows(ctx context.Context, client *http.Client, token secret.Value, base string, want int) ([]gateway.Request, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		raw, err := control(ctx, client, token, http.MethodGet, base+"/control/requests?tenant="+e2eTenant)
		if err != nil {
			return nil, err
		}
		var rows []gateway.Request
		if err := json.Unmarshal(raw, &rows); err != nil {
			return nil, fmt.Errorf("request log: %w", err)
		}
		if len(rows) >= want {
			return rows, nil
		}
		if err := clock.Wait(ctx, clock.Real{}, 100*time.Millisecond); err != nil {
			return nil, fmt.Errorf("request log has %d rows, want %d: %w", len(rows), want, err)
		}
	}
}

func (tc gatewayE2ECase) validateRows(rows []gateway.Request) error {
	if len(rows) < tc.requests || (!tc.allowExtraRequests && len(rows) != tc.requests) {
		return fmt.Errorf("request log has %d rows, want %d", len(rows), tc.requests)
	}
	seen := map[string]bool{}
	for _, row := range rows {
		if row.Provider != tc.provider.Name || !slices.Contains(tc.models, row.Model) {
			return fmt.Errorf("request log has an unexpected provider/model %s/%s", row.Provider, row.Model)
		}
		if row.Status != http.StatusOK || row.CostUSD <= 0 || row.TokensIn+row.CacheRead+row.CacheWrite <= 0 || row.TokensOut <= 0 {
			return fmt.Errorf("%s: HTTP %d, want 200 with recorded token usage and cost", row.Model, row.Status)
		}
		seen[row.Model] = true
	}
	for _, model := range tc.models {
		if !seen[model] {
			return fmt.Errorf("request log has no metered requests for %s", model)
		}
	}
	return nil
}
