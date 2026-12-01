package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func runLint(ctx context.Context, e *env, args []string) error {
	only, err := lintOnly(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	start := time.Now()
	defer e.total("lint", start)
	if only != "web" {
		if err := e.timed("loftbox-vet", func() error {
			return e.runVet(ctx, filepath.Join(e.root, "lint"), "run", "./cmd/loftbox-vet", "-C", e.root)
		}); err != nil {
			return err
		}
	}
	if only != "go" {
		if err := e.timed("oxlint", func() error {
			if err := pnpmInstalled(ctx, e, oxlintDir); err != nil {
				return err
			}
			return e.run(ctx, e.root, "node", filepath.Join(oxlintDir, "run.mjs"), e.root)
		}); err != nil {
			return err
		}
		for _, pkg := range jsPackages(e) {
			if err := e.timed("typecheck "+pkg, func() error {
				return typecheck(ctx, e, pkg)
			}); err != nil {
				return err
			}
		}
		if _, err := os.Stat(filepath.Join(e.root, browserDir, "package.json")); err == nil {
			if err := e.timed("typecheck "+browserDir, func() error {
				return typecheck(ctx, e, browserDir)
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func lintOnly(args []string) (string, error) {
	only := "all"
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--only" || arg == "-only":
			if i+1 == len(args) {
				return "", errors.New("--only needs go or web")
			}
			i++
			only = args[i]
		case arg == "--help" || arg == "-h":
			return "", errors.New("usage: loftdev lint [--only go|web]")
		case strings.HasPrefix(arg, "--only="):
			only = strings.TrimPrefix(arg, "--only=")
		case strings.HasPrefix(arg, "-only="):
			only = strings.TrimPrefix(arg, "-only=")
		default:
			return "", fmt.Errorf("unknown argument %q (usage: loftdev lint [--only go|web])", arg)
		}
	}
	switch only {
	case "all", "go", "web":
		return only, nil
	}
	return "", fmt.Errorf("--only %q: choose go or web", only)
}

func jsPackages(e *env) []string {
	var out []string
	for _, dir := range []string{"agent", "claude", "codex", "web/portal", "web/admin", "web/workspace", "web/desktop"} {
		if _, err := os.Stat(filepath.Join(e.root, dir, "package.json")); err == nil {
			out = append(out, dir)
		}
	}
	return out
}

const oxlintDir = "lint/oxlint"

func pnpmInstalled(ctx context.Context, e *env, pkg string) error {
	return e.ensureInstall(pkg, func(dir string) error {
		return e.run(ctx, filepath.Join(e.root, dir), "pnpm", "install", "--frozen-lockfile")
	})
}

func (e *env) ensureInstall(pkg string, install func(string) error) error {
	dir := pkg
	if strings.HasPrefix(pkg, "web/") && pkg != browserDir {
		dir = "web"
	}
	if e.installed[dir] {
		return nil
	}
	if err := install(dir); err != nil {
		return err
	}
	if e.installed == nil {
		e.installed = make(map[string]bool)
	}
	e.installed[dir] = true
	return nil
}

func pnpm(ctx context.Context, e *env, pkg string, script string, args ...string) error {
	if err := pnpmInstalled(ctx, e, pkg); err != nil {
		return err
	}
	return e.run(ctx, filepath.Join(e.root, pkg), "pnpm", append([]string{"run", script}, args...)...)
}

func typecheck(ctx context.Context, e *env, pkg string) error {
	return pnpm(ctx, e, pkg, "typecheck", "--incremental", "--tsBuildInfoFile", e.buildInfo(pkg))
}

func (e *env) buildInfo(pkg string) string {
	return e.lab("tsc", strings.ReplaceAll(pkg, "/", "-")+".tsbuildinfo")
}

func appTest(ctx context.Context, e *env, pkg string) error {
	if err := pnpmInstalled(ctx, e, pkg); err != nil {
		return err
	}
	c := e.cmd(ctx, filepath.Join(e.root, pkg), "pnpm", "run", "test")
	c.Env = workerEnv(os.Environ(), vitestWorkers, hostMemory())
	if err := c.Run(); err != nil {
		return fmt.Errorf("pnpm run test in %s: %w", pkg, err)
	}
	return nil
}
