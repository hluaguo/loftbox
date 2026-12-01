package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"loftbox/internal/shared/reporoot"
)

const vetMemLimit = "2GiB"

type env struct {
	installed map[string]bool
	root      string
	rootErr   error
	nix       []string
	stdout    io.Writer
	stderr    io.Writer
}

func newEnv() (*env, error) {
	wd, err := os.Getwd()
	if err != nil {
		return nil, fmt.Errorf("working directory: %w", err)
	}
	root, rootErr := reporoot.Find(wd)
	nix := []string{"nix"}
	if v := strings.Fields(os.Getenv("LOFTDEV_NIX")); len(v) > 0 {
		nix = v
	}
	return &env{root: root, rootErr: rootErr, nix: nix, stdout: os.Stdout, stderr: os.Stderr}, nil
}

func (e *env) needRoot() error { return e.rootErr }

func (e *env) lab(parts ...string) string {
	return filepath.Join(append([]string{e.root, ".lab"}, parts...)...)
}

func (e *env) step(name string) {
	fmt.Fprintf(e.stdout, "== %s\n", name)
}

func (e *env) timed(name string, f func() error) error {
	e.step(name)
	start := time.Now()
	err := f()
	fmt.Fprintf(e.stdout, "   %s: %s\n", name, time.Since(start).Round(time.Millisecond))
	return err
}

func (e *env) total(name string, start time.Time) {
	fmt.Fprintf(e.stdout, "== %s total: %s\n", name, time.Since(start).Round(time.Millisecond))
}

func (e *env) runVet(ctx context.Context, dir string, args ...string) error {
	if batch := os.Getenv("LOFTDEV_VET_BATCH"); batch != "" {
		args = append(args, "-batch", batch)
	}
	c := e.cmd(ctx, dir, "go", args...)
	c.Env = memLimited(os.Environ())
	if err := c.Run(); err != nil {
		return fmt.Errorf("go %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

func memLimited(environ []string) []string {
	out := make([]string, 0, len(environ)+1)
	for _, entry := range environ {
		if strings.HasPrefix(entry, "GOMEMLIMIT=") {
			continue
		}
		out = append(out, entry)
	}
	limit := os.Getenv("LOFTDEV_VET_MEMLIMIT")
	if limit == "" {
		limit = vetMemLimit
	}
	return append(out, "GOMEMLIMIT="+limit)
}

func (e *env) cmd(ctx context.Context, dir string, name string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, name, args...)
	c.Dir = dir
	c.Stdout = e.stdout
	c.Stderr = e.stderr
	return c
}

func (e *env) run(ctx context.Context, dir string, name string, args ...string) error {
	if err := e.cmd(ctx, dir, name, args...).Run(); err != nil {
		return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return nil
}

func (e *env) output(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	var out bytes.Buffer
	c := e.cmd(ctx, dir, name, args...)
	c.Stdout = &out
	if err := c.Run(); err != nil {
		return nil, fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return out.Bytes(), nil
}

func (e *env) nixCommand(ctx context.Context, args ...string) *exec.Cmd {
	full := append(append([]string{}, e.nix[1:]...), args...)
	c := e.cmd(ctx, e.root, e.nix[0], full...)
	c.Env = withoutDeepSeekKey(os.Environ())
	return c
}

func (e *env) nixRun(ctx context.Context, args ...string) error {
	if err := e.nixCommand(ctx, args...).Run(); err != nil {
		return fmt.Errorf("nix %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

func (e *env) nixOutput(ctx context.Context, args ...string) ([]byte, error) {
	var out bytes.Buffer
	c := e.nixCommand(ctx, args...)
	c.Stdout = &out
	if err := c.Run(); err != nil {
		return nil, fmt.Errorf("nix %s: %w", strings.Join(args, " "), err)
	}
	return out.Bytes(), nil
}
