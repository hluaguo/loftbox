package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

const browserDir = "web/e2e"

func chromiumPath() (string, error) {
	if name := os.Getenv("LOFTBOX_CHROMIUM"); name != "" {
		path, err := exec.LookPath(name)
		if err != nil {
			return "", fmt.Errorf("LOFTBOX_CHROMIUM %q: %w", name, err)
		}
		return filepath.Abs(path)
	}
	for _, name := range []string{"chromium", "chromium-browser", "google-chrome"} {
		if path, err := exec.LookPath(name); err == nil {
			return filepath.Abs(path)
		}
	}
	return "", nil
}

func runBrowser(ctx context.Context, e *env, args []string) error {
	if err := e.needRoot(); err != nil {
		return err
	}
	browser, err := chromiumPath()
	if err != nil {
		return err
	}
	for _, app := range webApps {
		if err := e.timed("build "+app.dir, func() error {
			return pnpm(ctx, e, app.dir, "build")
		}); err != nil {
			return err
		}
	}
	fixtures := e.lab("e2e", "fixtures")
	if err := os.MkdirAll(fixtures, 0o700); err != nil {
		return fmt.Errorf("create browser fixture directory: %w", err)
	}
	for _, fixture := range []struct{ name, pkg string }{
		{"portal", "./internal/host/portal"},
		{"guest", "./internal/guest/loftd"},
	} {
		if err := e.timed("build browser fixture "+fixture.name, func() error {
			return e.run(ctx, e.root, "go", "test", "-c", "-tags", "browser", "-o", filepath.Join(fixtures, fixture.name), fixture.pkg)
		}); err != nil {
			return err
		}
	}
	if err := pnpmInstalled(ctx, e, browserDir); err != nil {
		return err
	}
	return e.timed("headless Playwright", func() error {
		cmd := e.cmd(ctx, filepath.Join(e.root, browserDir), "pnpm", append([]string{"run", "test"}, args...)...)
		cmd.Env = append(workerEnv(os.Environ(), browserWorkers, hostMemory()), "LOFTBOX_CHROMIUM="+browser)
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("browser tests (report: %s): %w", e.lab("e2e", "report", "index.html"), err)
		}
		return nil
	})
}
