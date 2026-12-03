package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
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
		if err := e.timed("gofmt", func() error {
			files, err := goSourceFiles(e.root)
			if err != nil {
				return err
			}
			if len(files) == 0 {
				return nil
			}
			out, err := e.output(ctx, e.root, "gofmt", append([]string{"-l"}, files...)...)
			if err != nil {
				return err
			}
			if files := gofmtFiles(out); len(files) > 0 {
				return fmt.Errorf("gofmt would rewrite: %s (run gofmt -w)", strings.Join(files, " "))
			}
			return nil
		}); err != nil {
			return err
		}
		if err := e.timed("go vet", func() error {
			return e.run(ctx, e.root, "go", "vet", "./...")
		}); err != nil {
			return err
		}
	}
	if only != "go" {
		for _, pkg := range jsPackages(e) {
			if err := e.timed("typecheck "+pkg, func() error {
				return pnpm(ctx, e, pkg, "typecheck")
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
		case strings.HasPrefix(arg, "--only="):
			only = strings.TrimPrefix(arg, "--only=")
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
	for _, dir := range []string{"agent", "claude", "codex", "web/portal", "web/workspace", "web/desktop"} {
		if _, err := os.Stat(filepath.Join(e.root, dir, "package.json")); err == nil {
			out = append(out, dir)
		}
	}
	return out
}

func pnpmInstalled(ctx context.Context, e *env, pkg string) error {
	dir := pkg
	if strings.HasPrefix(pkg, "web/") {
		dir = "web"
	}
	if e.installed[dir] {
		return nil
	}
	if err := e.run(ctx, filepath.Join(e.root, dir), "pnpm", "install", "--frozen-lockfile"); err != nil {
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

func appTest(ctx context.Context, e *env, pkg string) error {
	return pnpm(ctx, e, pkg, "test")
}

// Keep downloaded toolchains and dependencies out of the project formatter.
func goSourceFiles(root string) ([]string, error) {
	var files []string
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if path != root && (strings.HasPrefix(entry.Name(), ".") || entry.Name() == "node_modules" || entry.Name() == "vendor") {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.Type().IsRegular() && strings.HasSuffix(entry.Name(), ".go") {
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			files = append(files, rel)
		}
		return nil
	})
	return files, err
}
