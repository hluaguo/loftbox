package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"time"

	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/reporoot"
)

type env struct {
	root           string
	stdout, stderr io.Writer
}

func operatorCommand(run func(context.Context, *env, []string) error) func(context.Context, *slog.Logger, []string) error {
	return func(ctx context.Context, _ *slog.Logger, args []string) error {
		wd, err := os.Getwd()
		if err != nil {
			return fmt.Errorf("working directory: %w", err)
		}
		root, err := reporoot.Find(wd)
		if err != nil {
			return err
		}
		return run(ctx, &env{root, os.Stdout, os.Stderr}, args)
	}
}

func (e *env) nixRun(ctx context.Context, args ...string) error {
	cmd := strings.Fields(os.Getenv("LOFTBOX_NIX"))
	if len(cmd) == 0 {
		cmd = []string{"nix"}
	}
	if err := e.cmd(ctx, e.root, cmd[0], append(cmd[1:], args...)...).Run(); err != nil {
		return fmt.Errorf("nix %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

func (e *env) step(name string) {
	fmt.Fprintf(e.stdout, "== %s\n", name)
}

func (e *env) cmd(ctx context.Context, dir string, name string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, name, args...)
	c.Dir = dir
	c.Stdout = e.stdout
	c.Stderr = e.stderr
	return c
}

func (e *env) waitFor(ctx context.Context, within time.Duration, ok func(context.Context) bool) error {
	ctx, cancel := context.WithTimeout(ctx, within)
	defer cancel()
	for !ok(ctx) {
		if err := clock.Wait(ctx, clock.Real{}, 2*time.Second); err != nil {
			return err
		}
	}
	return nil
}
