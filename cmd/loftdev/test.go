package main

import (
	"context"
	"errors"
	"strings"
	"time"
)

var appTestDirs = map[string]string{
	"agent":         "agent",
	"claude":        "claude",
	"codex":         "codex",
	"portal":        "web/portal",
	"admin":         "web/admin",
	"workspace":     "web/workspace",
	"desktop":       "web/desktop",
	"web/portal":    "web/portal",
	"web/admin":     "web/admin",
	"web/workspace": "web/workspace",
	"web/desktop":   "web/desktop",
}

func appTestDir(e *env, name string) (string, bool) {
	dir, ok := appTestDirs[name]
	if !ok {
		return "", false
	}
	for _, pkg := range jsPackages(e) {
		if pkg == dir {
			return dir, true
		}
	}
	return "", false
}

func goPackageArg(arg string) string {
	if arg == "." || arg == "..." || strings.HasPrefix(arg, "./") || strings.HasPrefix(arg, "../") || strings.HasPrefix(arg, "/") {
		return arg
	}
	if rest, ok := strings.CutPrefix(arg, "loftbox/"); ok {
		return "./" + rest
	}
	return "./" + arg
}

func runTest(ctx context.Context, e *env, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: loftdev test <go package|app> [target...]")
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	start := time.Now()
	defer e.total("test", start)
	for _, arg := range args {
		if dir, ok := appTestDir(e, arg); ok {
			if err := e.timed("test "+dir, func() error {
				return appTest(ctx, e, dir)
			}); err != nil {
				return err
			}
			continue
		}
		pkg := goPackageArg(arg)
		if err := e.timed("go test "+pkg, func() error {
			return e.run(ctx, e.root, "go", "test", "-p", "1", pkg)
		}); err != nil {
			return err
		}
	}
	return nil
}
