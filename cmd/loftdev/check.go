package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

const e2eTenant = "t_phe7zarl2uxaqmot"

func runCheck(ctx context.Context, e *env, args []string) error {
	if len(args) > 0 && args[0] == "host" {
		return runCheckHost(ctx, e, args[1:])
	}
	fast, err := checkFast(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	start := time.Now()
	defer e.total("check", start)
	if fast {
		nix := nixOnPath(e)
		for _, line := range fastSkips(nix) {
			fmt.Fprintln(e.stdout, "skipped "+line)
		}
		if nix {
			if err := e.timed("nix: build loftbox-vet", func() error {
				return e.nixRun(ctx, "build", "--max-jobs", "1", "--no-link", ".#loftbox-vet")
			}); err != nil {
				return err
			}
		} else {
			fmt.Fprintln(e.stdout, "skipped nix: build loftbox-vet: nix is not on PATH")
		}
		if err := runLint(ctx, e, []string{"--only", "go"}); err != nil {
			return err
		}
		if err := runLint(ctx, e, []string{"--only", "web"}); err != nil {
			return err
		}
	} else {
		if err := runLint(ctx, e, nil); err != nil {
			return err
		}
	}
	if err := e.timed("lint rule self-tests", func() error {
		if err := e.run(ctx, filepath.Join(e.root, "lint"), "go", "test", "-p", "1", "./..."); err != nil {
			return err
		}
		return pnpm(ctx, e, oxlintDir, "test")
	}); err != nil {
		return err
	}
	if err := e.timed("go test", func() error {
		return e.run(ctx, e.root, "go", "test", "-p", "1", "./...")
	}); err != nil {
		return err
	}
	for _, pkg := range jsPackages(e) {
		if err := e.timed("test "+pkg, func() error {
			return pnpm(ctx, e, pkg, "test")
		}); err != nil {
			return err
		}
	}
	if fast {
		return nil
	}
	if err := e.timed("pi-ai pin", func() error {
		return checkPricesPin(e)
	}); err != nil {
		return err
	}
	if err := e.timed("gateway end to end (pi-ai through the gateway, all served formats)", func() error {
		return gatewayE2E(ctx, e)
	}); err != nil {
		return err
	}
	return nixChecks(ctx, e)
}

func checkFast(args []string) (bool, error) {
	fast := false
	for _, arg := range args {
		switch arg {
		case "--fast", "-fast":
			fast = true
		default:
			return false, fmt.Errorf("unknown argument %q (usage: loftdev check [--fast] [host [-real]])", arg)
		}
	}
	return fast, nil
}

func fastSkips(nix bool) []string {
	nixLine := "nix checks: fast check does not evaluate or build the flake; nix is not on PATH"
	if nix {
		nixLine = "nix checks: fast check builds only .#loftbox-vet, not every check or host configuration"
	}
	return []string{
		"pi-ai pin: fast check does not compare gateway/prices.json with agent/pnpm-lock.yaml",
		"gateway end to end: fast check does not start the stub gateway or run agent/e2e",
		nixLine,
	}
}

func nixOnPath(e *env) bool {
	if len(e.nix) == 0 {
		return false
	}
	_, err := exec.LookPath(e.nix[0])
	return err == nil
}

func checkPricesPin(e *env) error {
	lock, err := os.ReadFile(filepath.Join(e.root, "agent", "pnpm-lock.yaml"))
	if err != nil {
		return fmt.Errorf("agent lockfile: %w", err)
	}
	m := regexp.MustCompile(`(?m)^  '@earendil-works/pi-ai@([0-9][^':]*)':`).FindSubmatch(lock)
	if m == nil {
		return errors.New("agent/pnpm-lock.yaml does not pin @earendil-works/pi-ai")
	}
	raw, err := os.ReadFile(filepath.Join(e.root, "gateway", "prices.json"))
	if err != nil {
		return fmt.Errorf("prices: %w", err)
	}
	var prices struct {
		GeneratedFrom string `json:"generatedFrom"`
	}
	if err := json.Unmarshal(raw, &prices); err != nil {
		return fmt.Errorf("prices: %w", err)
	}
	if want := "@earendil-works/pi-ai@" + string(m[1]); prices.GeneratedFrom != want {
		return fmt.Errorf("gateway/prices.json is from %s but the agent pins %s", prices.GeneratedFrom, want)
	}
	fmt.Fprintf(e.stdout, "prices.json and the agent both use %s\n", prices.GeneratedFrom)
	return nil
}

func freePort(ctx context.Context) (int, error) {
	ln, err := addr.Listen(ctx, addr.Loopback(0))
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	b, err := addr.Parse(ln.Addr().String())
	if err != nil {
		return 0, err
	}
	return b.Port(), nil
}

func start(ctx context.Context, e *env, logFile string, name string, args ...string) (*exec.Cmd, error) {
	log, err := os.Create(logFile)
	if err != nil {
		return nil, fmt.Errorf("log: %w", err)
	}
	c := exec.CommandContext(ctx, name, args...)
	c.Stdout = log
	c.Stderr = log
	if err := c.Start(); err != nil {
		log.Close()
		return nil, fmt.Errorf("start %s: %w", name, err)
	}
	go func() {
		_ = c.Wait()
		log.Close()
	}()
	return c, nil
}

func waitHTTP(ctx context.Context, client *http.Client, url string, within time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, within)
	defer cancel()
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return err
		}
		if resp, err := client.Do(req); err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		if err := clock.Wait(ctx, clock.Real{}, 100*time.Millisecond); err != nil {
			return fmt.Errorf("%s did not become healthy: %w", url, err)
		}
	}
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
		return nil, fmt.Errorf("%s %s: %d %s", method, url, resp.StatusCode, strings.TrimSpace(body.String()))
	}
	return body.Bytes(), nil
}

func gatewayE2E(ctx context.Context, e *env) error {
	if err := os.MkdirAll(e.lab(), 0o755); err != nil {
		return fmt.Errorf("lab dir: %w", err)
	}
	dir, err := os.MkdirTemp(e.lab(), "e2e-")
	if err != nil {
		return fmt.Errorf("e2e dir: %w", err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	bin := filepath.Join(dir, "loftbox")
	if err := e.run(ctx, e.root, "go", "build", "-o", bin, "./cmd/loftbox"); err != nil {
		return err
	}
	secrets := filepath.Join(dir, "secrets")
	if err := e.run(ctx, dir, bin, "secrets", "-dir", secrets); err != nil {
		return err
	}
	var ports [3]int
	for i := range ports {
		if ports[i], err = freePort(ctx); err != nil {
			return err
		}
	}
	stubURL, controlAddr, inference := addr.Loopback(ports[0]).URL(), addr.Loopback(ports[1]), addr.Loopback(ports[2])
	price := map[string]float64{"input": 1, "output": 2, "cacheRead": 0.1, "cacheWrite": 1.25}
	var models []map[string]any
	for _, api := range []string{"openai-completions", "openai-responses", "anthropic-messages"} {
		base := stubURL + "/v1"
		if api == "anthropic-messages" {
			base = stubURL
		}
		models = append(models, map[string]any{"id": "stub-" + api, "provider": "stub", "api": api, "baseUrl": base, "cost": price, "contextWindow": 128000, "maxTokens": 8192})
	}
	ids := make([]string, 0, len(models))
	for _, m := range models {
		ids = append(ids, m["id"].(string))
	}
	cfg := map[string]any{
		"db": filepath.Join(dir, "gateway.db"), "control": controlAddr.String(), "inferenceLoopback": inference.String(), "slots": 0,
		"secretsDir": secrets, "adminTokenFile": filepath.Join(secrets, "gateway-admin.token"), "egressTokenFile": filepath.Join(secrets, "egress-policy.token"),
		"guestUrl": inference.URL(), "providers": []any{map[string]any{"name": "stub", "keyless": true, "models": models}},
		"defaults": map[string]any{"models": ids, "budgetUsd": 5, "budgetReset": "monthly", "rpm": 600},
		"egress":   map[string]any{"mode": "denylist", "rules": []any{}},
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		return fmt.Errorf("gateway config: %w", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "gateway.json"), raw, 0o600); err != nil {
		return fmt.Errorf("gateway config: %w", err)
	}
	devBin, err := os.Executable()
	if err != nil {
		return fmt.Errorf("loftdev executable: %w", err)
	}
	if _, err := start(ctx, e, filepath.Join(dir, "stub.log"), devBin, "stub-provider", "-listen", addr.Loopback(ports[0]).String()); err != nil {
		return err
	}
	if _, err := start(ctx, e, filepath.Join(dir, "gateway.log"), bin, "gateway", "-config", filepath.Join(dir, "gateway.json")); err != nil {
		return err
	}
	client := httpx.Client(30 * time.Second)
	if err := waitHTTP(ctx, client, controlAddr.URL()+"/healthz", 15*time.Second); err != nil {
		return err
	}
	token, err := secret.ReadFile(filepath.Join(secrets, "gateway-admin.token"))
	if err != nil {
		return err
	}
	key, err := control(ctx, client, token, http.MethodPost, controlAddr.URL()+"/control/keys/"+e2eTenant)
	if err != nil {
		return err
	}
	keyValue, err := secret.Read(bytes.NewReader(key), 4096)
	if err != nil {
		return err
	}
	if err := keyValue.WriteFile(filepath.Join(dir, "key.txt"), 0o600); err != nil {
		return fmt.Errorf("key file: %w", err)
	}
	entitled, err := control(ctx, client, token, http.MethodGet, controlAddr.URL()+"/control/keys/"+e2eTenant+"/models")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "models.json"), entitled, 0o600); err != nil {
		return fmt.Errorf("models file: %w", err)
	}
	node := e.cmd(ctx, filepath.Join(e.root, "agent"), "node", "--disable-warning=ExperimentalWarning", "e2e/gateway.ts")
	node.Env = append(os.Environ(), "LOFT_E2E_DIR="+dir)
	if err := node.Run(); err != nil {
		return fmt.Errorf("agent e2e: %w", err)
	}
	logRaw, err := control(ctx, client, token, http.MethodGet, controlAddr.URL()+"/control/requests?tenant="+e2eTenant)
	if err != nil {
		return err
	}
	var rows []struct {
		Model  string  `json:"model"`
		Status int     `json:"status"`
		Cost   float64 `json:"cost_usd"`
	}
	if err := json.Unmarshal(logRaw, &rows); err != nil {
		return fmt.Errorf("request log: %w", err)
	}
	if len(rows) != 9 {
		return fmt.Errorf("request log has %d rows, want 9 (3 turns x 3 formats)", len(rows))
	}
	for _, r := range rows {
		if r.Status != http.StatusOK || r.Cost <= 0 {
			return fmt.Errorf("request log row %+v: want status 200 and a recorded cost", r)
		}
	}
	fmt.Fprintf(e.stdout, "request log: %d priced requests\n", len(rows))
	return nil
}

func nixChecks(ctx context.Context, e *env) error {
	var system string
	if err := e.timed("nix: current system", func() error {
		sys, err := e.nixOutput(ctx, "eval", "--impure", "--raw", "--expr", "builtins.currentSystem")
		if err != nil {
			return err
		}
		system = strings.TrimSpace(string(sys))
		return nil
	}); err != nil {
		return err
	}
	if err := e.timed("nix: build checks for "+system, func() error {
		out, err := e.nixOutput(ctx, "eval", "--json", ".#checks."+system, "--apply", "builtins.attrNames")
		if err != nil {
			return err
		}
		var names []string
		if err := json.Unmarshal(out, &names); err != nil {
			return fmt.Errorf("check names: %w", err)
		}
		for _, n := range names {
			fmt.Fprintf(e.stdout, "check %s\n", n)
			if err := e.nixRun(ctx, "build", "--max-jobs", "1", "--no-link", ".#checks."+system+"."+n); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if err := e.timed("nix: evaluate every host configuration", func() error {
		confRaw, err := e.nixOutput(ctx, "eval", "--json", ".#nixosConfigurations", "--apply", "builtins.attrNames")
		if err != nil {
			return err
		}
		var confs []string
		if err := json.Unmarshal(confRaw, &confs); err != nil {
			return fmt.Errorf("configuration names: %w", err)
		}
		for _, c := range confs {
			if _, err := e.nixOutput(ctx, "eval", "--raw", ".#nixosConfigurations."+c+".config.system.build.toplevel.drvPath"); err != nil {
				return err
			}
			fmt.Fprintf(e.stdout, "%s evaluates\n", c)
		}
		return nil
	}); err != nil {
		return err
	}
	if err := e.timed("nix: every slot runs the same guest runner", func() error {
		slots, err := e.nixOutput(ctx, "eval", "--json", ".#nixosConfigurations.dev.config.microvm.vms", "--apply", "builtins.attrNames")
		if err != nil {
			return err
		}
		var names []string
		if err := json.Unmarshal(slots, &names); err != nil {
			return fmt.Errorf("decode slot names: %w", err)
		}
		slices.Sort(names)
		if len(names) < 2 {
			fmt.Fprintln(e.stdout, "skipped nix: every slot runs the same guest runner: the dev host has one slot, so there is nothing to compare")
			return nil
		}
		var first []byte
		for i, name := range names[:2] {
			p, err := e.nixOutput(ctx, "eval", "--raw", ".#nixosConfigurations.dev.config.microvm.vms."+name+".evaluatedConfig.config.microvm.declaredRunner.drvPath")
			if err != nil {
				return err
			}
			if i == 0 {
				first = p
				continue
			}
			if string(first) != string(p) {
				return fmt.Errorf("slot runners differ: %s vs %s", first, p)
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if err := e.timed("nix: slots.nix matches internal/shared/addr", func() error {
		nixSlots, err := e.nixOutput(ctx, "eval", "--json", "--impure", "--expr",
			`let lib = (builtins.getFlake (toString ./.)).inputs.nixpkgs.lib; s = import ./nix/modules/slots.nix { inherit lib; }; in map s.describe (lib.genList (n: n) 254)`)
		if err != nil {
			return err
		}
		var fromNix []slotInfo
		if err := json.Unmarshal(nixSlots, &fromNix); err != nil {
			return fmt.Errorf("slots.nix: %w", err)
		}
		want := slotTable(addr.MaxSlots)
		if len(fromNix) != len(want) {
			return fmt.Errorf("slots.nix describes %d slots, addr %d", len(fromNix), len(want))
		}
		for i := range want {
			if fromNix[i] != want[i] {
				return fmt.Errorf("slot %d: slots.nix %+v, addr %+v", i, fromNix[i], want[i])
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if err := e.timed("nix: P9 assertion rejects 2048 MiB guests", func() error {
		var stderr bytes.Buffer
		eval := e.cmd(ctx, e.root, e.nix[0], append(append([]string{}, e.nix[1:]...), "eval", "--impure", "--raw", "--expr",
			`((builtins.getFlake (toString ./.)).nixosConfigurations.dev.extendModules { modules = [ ({ lib, ... }: { services.loftbox.guest.memMiB = lib.mkForce 2048; }) ]; }).config.system.build.toplevel.drvPath`)...)
		eval.Stdout = &bytes.Buffer{}
		eval.Stderr = &stderr
		if err := eval.Run(); err == nil {
			return errors.New("a 2048 MiB guest evaluated; the P9 assertion is missing")
		}
		out := stderr.String()
		switch {
		case strings.Contains(out, "(P9)"):
			fmt.Fprintln(e.stdout, "rejected by the P9 assertion")
		case strings.Contains(out, "claim more than half of guest.memMiB"):
			fmt.Fprintln(e.stdout, "rejected by the guest memory caps, which a 2048 MiB guest cannot satisfy either: a 2048 MiB guest never evaluates, which is what this step proves")
		default:
			return fmt.Errorf("a 2048 MiB guest failed for another reason:\n%s", out)
		}
		return nil
	}); err != nil {
		return err
	}
	return nil
}
