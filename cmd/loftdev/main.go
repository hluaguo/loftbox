package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"loftbox/internal/shared/clock"
)

type command struct {
	usage   string
	purpose string
	run     func(ctx context.Context, env *env, args []string) error
}

var commands = map[string]command{
	"stub-provider":       {"stub-provider [-listen address] [-text-only]", "Serve the local development model provider.", runStub},
	"lint":                {"lint [--only go|web]", "Run loftbox-vet, loft-oxlint and the web typechecks.", runLint},
	"check":               {checkUsage, "Run native tests and Nix checks; --local skips Nix, host checks a live VM.", runCheck},
	"smoke":               {smokeUsage, "Run local smoke checks: DeepSeek (live or fixture), gateway formats, OIDC, packaged agents, or all offline fixtures.", runSmoke},
	"gen":                 {"gen prices -from <pi-ai package dir> [-check]", "Regenerate gateway/prices.json from the pinned pi-ai package, or check it.", runGen},
	"slots":               {"slots [-n 254]", "Print the slot table: TAP name, host and guest IP, MAC and hostfwd.", runSlots},
	"up":                  {devUpUsage, "Boot the dev host VM; --deepseek uses the key in .dev.env for billed DeepSeek Flash requests.", runUp},
	"dev-deepseek-models": {"dev-deepseek-models", "Internal DeepSeek dev host boot step, run by systemd with the gateway control credential.", runDevDeepSeekModels},
	"down":                {"down", "Power off the dev host VM.", runDown},
	"status":              {"status", "Show the dev VM, its host units and portal health.", runStatus},
	"ssh":                 {"ssh [command...]", "Run a command in the dev host VM.", runSSH},
	"test":                {"test <go package|app>...", "Run Go package tests or an app test suite with per-step timing.", runTest},
	"e2e":                 {"e2e [Playwright options]", "Run headless browser tests against isolated local portal and guest services.", runBrowser},
	"web":                 {"web <workspace|portal|admin|desktop>", "Run one web app's Vite dev server against the dev host VM.", runWeb},
}

func usage() string {
	names := make([]string, 0, len(commands))
	for name := range commands {
		names = append(names, name)
	}
	sort.Strings(names)
	lines := []string{"usage: loftdev <command>", ""}
	for _, name := range names {
		lines = append(lines, fmt.Sprintf("  loftdev %-56s  %s", commands[name].usage, commands[name].purpose))
	}
	lines = append(lines, "", "Run 'loftdev help <command>' for one command.")
	return strings.Join(lines, "\n")
}

func helpFor(c command) string {
	return fmt.Sprintf("usage: loftdev %s\n\n%s", c.usage, c.purpose)
}

func runCommand(ctx context.Context, e *env, cmd command, args []string) error {
	if args[0] != "lint" && args[0] != "e2e" && (args[0] != "check" || len(args) > 1 && args[1] == "host") {
		return cmd.run(ctx, e, args[1:])
	}
	dir, err := os.UserCacheDir()
	if err != nil {
		return fmt.Errorf("locate check lock: %w", err)
	}
	dir = filepath.Join(dir, "loftdev")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create lock directory: %w", err)
	}
	lock, err := os.OpenFile(filepath.Join(dir, "check.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return fmt.Errorf("open check lock: %w", err)
	}
	defer lock.Close()
	for waiting := false; ; waiting = true {
		err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return cmd.run(ctx, e, args[1:])
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return fmt.Errorf("lock checks: %w", err)
		}
		if !waiting {
			fmt.Fprintln(e.stderr, "waiting for another loftdev lint, check or e2e to finish")
		}
		if err := clock.Wait(ctx, clock.Real{}, time.Second); err != nil {
			return err
		}
	}
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, usage())
		os.Exit(2)
	}
	if args[0] == "help" {
		if len(args) == 1 {
			fmt.Fprintln(os.Stdout, usage())
			return
		}
		c, ok := commands[args[1]]
		if !ok || len(args) > 2 {
			fmt.Fprintf(os.Stderr, "loftdev: unknown command %q\n", args[1])
			fmt.Fprintln(os.Stderr, usage())
			os.Exit(2)
		}
		fmt.Fprintln(os.Stdout, helpFor(c))
		return
	}
	if args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(os.Stdout, usage())
		return
	}
	cmd, ok := commands[args[0]]
	if !ok {
		fmt.Fprintln(os.Stderr, usage())
		fmt.Fprintf(os.Stderr, "loftdev: unknown command %q\n", args[0])
		os.Exit(2)
	}
	if len(args) > 1 && (args[1] == "--help" || args[1] == "-h") {
		fmt.Fprintln(os.Stdout, helpFor(cmd))
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	e, err := newEnv()
	if err == nil {
		err = runCommand(ctx, e, cmd, args)
	}
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			fmt.Fprintln(os.Stderr, "loftdev:", err)
		}
		os.Exit(1)
	}
}
