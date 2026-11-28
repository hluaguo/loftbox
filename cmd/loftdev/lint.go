package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

func runLint(ctx context.Context, e *env, args []string) error {
	if len(args) != 0 {
		return errors.New("usage: loftdev lint")
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	e.step("loftbox-vet")
	if err := e.run(ctx, filepath.Join(e.root, "lint"), "go", "run", "./cmd/loftbox-vet", "-C", e.root); err != nil {
		return err
	}
	e.step("oxlint")
	if err := pnpmInstalled(ctx, e, oxlintDir); err != nil {
		return err
	}
	if err := e.run(ctx, e.root, "node", filepath.Join(oxlintDir, "run.mjs"), e.root); err != nil {
		return err
	}
	for _, pkg := range jsPackages(e) {
		e.step("typecheck " + pkg)
		if err := pnpm(ctx, e, pkg, "typecheck"); err != nil {
			return err
		}
	}
	return nil
}

func jsPackages(e *env) []string {
	var out []string
	for _, dir := range []string{"agent", "web/portal", "web/admin", "web/workspace"} {
		if _, err := os.Stat(filepath.Join(e.root, dir, "package.json")); err == nil {
			out = append(out, dir)
		}
	}
	return out
}

const oxlintDir = "lint/oxlint"

func pnpmInstalled(ctx context.Context, e *env, pkg string) error {
	dir := filepath.Join(e.root, pkg)
	if _, err := os.Stat(filepath.Join(dir, "node_modules")); errors.Is(err, os.ErrNotExist) {
		return e.run(ctx, dir, "pnpm", "install", "--frozen-lockfile")
	}
	return nil
}

func pnpm(ctx context.Context, e *env, pkg string, script string) error {
	if err := pnpmInstalled(ctx, e, pkg); err != nil {
		return err
	}
	return e.run(ctx, filepath.Join(e.root, pkg), "pnpm", "run", script)
}
