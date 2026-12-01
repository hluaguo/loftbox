package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"loftbox/internal/shared/addr"
)

const checkUsage = "check [--local] [--fast] [host [-real]]"

type checkMode struct {
	fast  bool
	local bool
}

func runCheck(ctx context.Context, e *env, args []string) error {
	if len(args) > 0 && args[0] == "host" {
		return runCheckHost(ctx, e, args[1:])
	}
	mode, err := parseCheckMode(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	start := time.Now()
	defer e.total("check", start)
	buildVet := mode.buildNixVet(e)
	for _, line := range mode.skips(buildVet) {
		fmt.Fprintln(e.stdout, "skipped "+line)
	}
	if buildVet {
		if err := e.timed("nix: build loftbox-vet", func() error {
			return e.nixRun(ctx, "build", "--max-jobs", "1", "--no-link", ".#loftbox-vet")
		}); err != nil {
			return err
		}
	}
	if mode.fast {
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
		return mode.suite(e, oxlintDir, oxlintTestInputs, func() error { return pnpm(ctx, e, oxlintDir, "test") })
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
			if !strings.HasPrefix(pkg, "web/") {
				return appTest(ctx, e, pkg)
			}
			return mode.suite(e, pkg, webTestInputs, func() error { return appTest(ctx, e, pkg) })
		}); err != nil {
			return err
		}
	}
	if mode.fast {
		return nil
	}
	if err := runBrowser(ctx, e, nil); err != nil {
		return err
	}
	if err := e.timed("pi-ai pin", func() error {
		return checkPricesPin(e)
	}); err != nil {
		return err
	}
	if err := runSmokeGateway(ctx, e); err != nil {
		return err
	}
	if err := runSmokeFixture(ctx, e); err != nil {
		return err
	}
	if mode.local {
		return nil
	}
	return nixChecks(ctx, e)
}

func parseCheckMode(args []string) (checkMode, error) {
	var mode checkMode
	for _, arg := range args {
		switch arg {
		case "--fast", "-fast":
			mode.fast = true
		case "--local", "-local":
			mode.local = true
		default:
			return checkMode{}, fmt.Errorf("unknown argument %q (usage: loftdev %s)", arg, checkUsage)
		}
	}
	return mode, nil
}

func (m checkMode) suite(e *env, name string, inputs []string, f func() error) error {
	if !m.fast {
		return f()
	}
	return e.unlessPassed(name, inputs, f)
}

func (m checkMode) buildNixVet(e *env) bool {
	return m.fast && !m.local && nixOnPath(e)
}

func (m checkMode) skips(buildVet bool) []string {
	var lines []string
	if m.fast {
		lines = append(lines,
			"unchanged suites: fast check does not repeat a web app suite or the oxlint self-tests when their inputs match the last pass",
			"headless Playwright: fast check does not build the browser fixtures or run the browser suite",
			"pi-ai pin: fast check does not compare gateway/prices.json with agent/pnpm-lock.yaml",
			"gateway end to end: fast check does not start the stub gateway or run the DeepSeek-compatible fixture smoke",
		)
	}
	switch {
	case m.local:
		lines = append(lines, "nix checks: --local runs only native checks")
	case m.fast && buildVet:
		lines = append(lines, "nix checks: fast check builds only .#loftbox-vet, not every check or host configuration")
	case m.fast:
		lines = append(lines, "nix checks: fast check does not evaluate or build the flake; nix is not on PATH")
	}
	return lines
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
	core := regexp.MustCompile(`(?m)^  '@earendil-works/pi-agent-core@([0-9][^':]*)':`).FindSubmatch(lock)
	if core == nil || !bytes.Equal(core[1], m[1]) {
		return errors.New("agent/pnpm-lock.yaml must pin pi-agent-core and pi-ai to the same version")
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

const gitCheckoutFlake = `builtins.getFlake ("git+file://" + builtins.replaceStrings [ "%" " " "#" "?" ] [ "%25" "%20" "%23" "%3F" ] (toString ./.))`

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
	if err := e.timed("nix: developer secrets stay outside the flake source", func() error {
		raw, err := e.nixOutput(ctx, "eval", "--json", "--impure", "--expr",
			`let flake = `+gitCheckoutFlake+`; in builtins.filter (name: builtins.pathExists (flake.outPath + "/" + name)) [ ".dev.env" ".lab" ".lab-ssh" ]`)
		if err != nil {
			return err
		}
		var included []string
		if err := json.Unmarshal(raw, &included); err != nil {
			return fmt.Errorf("flake source: %w", err)
		}
		if len(included) != 0 {
			return fmt.Errorf("ignored developer files entered the Nix flake source: %s", strings.Join(included, ", "))
		}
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
	if err := e.timed("nix: DeepSeek dev mode is explicit and uses a volatile host credential", func() error {
		_, err := e.nixOutput(ctx, "eval", "--json", ".#nixosConfigurations", "--apply", `configs:
let
  offline = configs.dev.config;
  live = configs.dev-deepseek.config;
  credentials = cfg: cfg.systemd.services.loftbox-gateway.serviceConfig.LoadCredential;
in
assert offline.services.loftbox.gateway.providers == [];
assert !(builtins.any (c: builtins.match "provider-deepseek:.*" c != null) (credentials offline));
assert live.services.loftbox.gateway.providers == [ "deepseek" ];
assert live.services.loftbox.gateway.defaultModels == [ "deepseek-flash" ];
assert builtins.elem "provider-deepseek:`+devDeepSeekCredential+`" (credentials live);
assert live.systemd.services.loftbox-gateway.wantedBy == [];
assert live.systemd.services.loftbox-portal.wantedBy == [];
assert builtins.elem "loftbox-portal.service" live.systemd.services.loftdev-deepseek-models.requiredBy;
true`)
		return err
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
			`let flake = `+gitCheckoutFlake+`; lib = flake.inputs.nixpkgs.lib; s = import (flake.outPath + "/nix/modules/slots.nix") { inherit lib; }; in map s.describe (lib.genList (n: n) 254)`)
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
			`let flake = `+gitCheckoutFlake+`; in (flake.nixosConfigurations.dev.extendModules { modules = [ ({ lib, ... }: { services.loftbox.guest.memMiB = lib.mkForce 2048; }) ]; }).config.system.build.toplevel.drvPath`)...)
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
