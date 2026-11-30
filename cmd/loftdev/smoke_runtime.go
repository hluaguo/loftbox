package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
)

func smokeDir(root string) (string, error) {
	checkout, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", fmt.Errorf("resolve checkout: %w", err)
	}
	var parents []string
	if cache, err := os.UserCacheDir(); err == nil {
		parent := filepath.Join(cache, "loftdev")
		if os.MkdirAll(parent, 0o700) == nil {
			parents = append(parents, parent)
		}
	}
	parents = append(parents, os.TempDir(), "/tmp")
	for _, parent := range parents {
		outside, err := filepath.EvalSymlinks(parent)
		if err != nil {
			continue
		}
		relative, err := filepath.Rel(checkout, outside)
		if err != nil || filepath.IsLocal(relative) {
			continue
		}
		dir, err := os.MkdirTemp(outside, "loftdev-smoke-")
		if err == nil {
			return dir, nil
		}
	}
	return "", errors.New("cannot create an isolated smoke directory outside the checkout")
}

func withSmokeDir(e *env, run func(string) error) (err error) {
	dir, err := smokeDir(e.root)
	if err != nil {
		return err
	}
	defer func() {
		if cleanup := os.RemoveAll(dir); cleanup != nil {
			err = errors.Join(err, fmt.Errorf("remove smoke directory: %w", cleanup))
		}
	}()
	return run(dir)
}

func smokeEnvironment(dir string) []string {
	return []string{
		"PATH=" + os.Getenv("PATH"),
		"LANG=C.UTF-8",
		"HOME=" + filepath.Join(dir, "home"),
		"TMPDIR=" + filepath.Join(dir, "tmp"),
		"LOFT_E2E_DIR=" + dir,
	}
}

func smokeListener(ctx context.Context) (net.Listener, addr.Bind, error) {
	ln, err := addr.Listen(ctx, addr.Loopback(0))
	if err != nil {
		return nil, addr.Bind{}, err
	}
	bind, err := addr.Parse(ln.Addr().String())
	if err != nil {
		ln.Close()
		return nil, addr.Bind{}, err
	}
	return ln, bind, nil
}

func serveSmoke(ctx context.Context, ln net.Listener, handler http.Handler) func() error {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- httpx.Serve(ctx, ln, handler) }()
	return func() error {
		cancel()
		return <-done
	}
}

func withFixture(ctx context.Context, handler http.Handler, run func(addr.Bind) error) (err error) {
	ln, bind, err := smokeListener(ctx)
	if err != nil {
		return err
	}
	stop := serveSmoke(ctx, ln, handler)
	defer func() { err = errors.Join(err, stop()) }()
	return run(bind)
}
