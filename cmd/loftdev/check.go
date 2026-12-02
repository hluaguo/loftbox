package main

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const checkUsage = "check [--nix]"

func runCheck(ctx context.Context, e *env, args []string) error {
	withNix := false
	for _, arg := range args {
		switch arg {
		case "--nix", "-nix":
			withNix = true
		default:
			return fmt.Errorf("unknown argument %q (usage: loftdev %s)", arg, checkUsage)
		}
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	start := time.Now()
	defer e.total("check", start)
	if err := runLint(ctx, e, nil); err != nil {
		return err
	}
	if err := e.timed("go test", func() error {
		return e.run(ctx, e.root, "go", "test", "./...")
	}); err != nil {
		return err
	}
	for _, pkg := range jsPackages(e) {
		if err := e.timed("test "+pkg, func() error { return appTest(ctx, e, pkg) }); err != nil {
			return err
		}
	}
	if !withNix {
		return nil
	}
	return e.timed("nix flake check", func() error {
		return e.nixRun(ctx, "flake", "check", "--print-build-logs")
	})
}

func gofmtFiles(out []byte) []string {
	var files []string
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line != "" {
			files = append(files, line)
		}
	}
	return files
}
