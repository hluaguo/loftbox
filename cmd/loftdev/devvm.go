package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

const (
	devSSHPort = "2222"
	devPortal  = "http://127.0.0.1:8080"
	devVMAttr  = ".#nixosConfigurations.dev.config.system.build.vm"
)

func (e *env) dev(parts ...string) string { return e.lab(append([]string{"dev"}, parts...)...) }

func (e *env) sshArgs(extra ...string) []string {
	return append([]string{
		"-i", e.dev("id_ed25519"), "-p", devSSHPort,
		"-o", "StrictHostKeyChecking=accept-new", "-o", "UserKnownHostsFile=" + e.dev("known_hosts"),
		"-o", "ConnectTimeout=5", "-o", "BatchMode=yes", "root@127.0.0.1",
	}, extra...)
}

func (e *env) devPID() (int, bool) {
	raw, err := os.ReadFile(e.dev("vm.pid"))
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || syscall.Kill(pid, 0) != nil {
		return 0, false
	}
	return pid, true
}

func runUp(ctx context.Context, e *env, args []string) error {
	keyFile, attr, err := parseUp(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	if _, err := os.Stat("/dev/kvm"); err != nil {
		return fmt.Errorf("the dev host VM needs an x86_64 Linux machine with /dev/kvm: %w", err)
	}
	if pid, ok := e.devPID(); ok {
		return fmt.Errorf("dev VM already running (pid %d)", pid)
	}
	if err := os.MkdirAll(e.dev("share"), 0o755); err != nil {
		return fmt.Errorf("dev dir: %w", err)
	}
	if _, err := os.Stat(e.dev("id_ed25519")); errors.Is(err, os.ErrNotExist) {
		if err := e.run(ctx, e.dev(), "ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "loftdev", "-f", e.dev("id_ed25519")); err != nil {
			return err
		}
	}
	pub, err := os.ReadFile(e.dev("id_ed25519.pub"))
	if err != nil {
		return fmt.Errorf("dev key: %w", err)
	}
	if err := os.WriteFile(e.dev("share", "authorized_keys"), pub, 0o644); err != nil {
		return fmt.Errorf("authorized_keys: %w", err)
	}
	if _, err := os.Stat(e.dev("disk.qcow2")); errors.Is(err, os.ErrNotExist) {
		_ = os.Remove(e.dev("known_hosts"))
	}
	if keyFile != "" {
		if err := stageDeepSeekKey(keyFile, e.dev("share", "deepseek.key")); err != nil {
			return err
		}
	}
	e.step("build the dev host VM")
	if err := e.nixRun(ctx, "build", "--out-link", e.dev("vm"), attr); err != nil {
		return err
	}
	runners, err := filepath.Glob(e.dev("vm", "bin", "run-*-vm"))
	if err != nil || len(runners) != 1 {
		return fmt.Errorf("expected one VM runner in %s", e.dev("vm", "bin"))
	}
	log, err := os.Create(e.dev("vm.log"))
	if err != nil {
		return fmt.Errorf("vm log: %w", err)
	}
	defer log.Close()
	vm := exec.Command(runners[0], "-display", "none")
	vm.Dir = e.dev()
	vm.Env = append(os.Environ(), "NIX_DISK_IMAGE="+e.dev("disk.qcow2"), "LOFTDEV_SHARE="+e.dev("share"))
	vm.Stdout, vm.Stderr = log, log
	vm.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := vm.Start(); err != nil {
		return fmt.Errorf("start VM: %w", err)
	}
	pid := vm.Process.Pid
	if err := os.WriteFile(e.dev("vm.pid"), []byte(strconv.Itoa(pid)), 0o644); err != nil {
		return fmt.Errorf("pid file: %w", err)
	}
	e.step("wait for SSH")
	if err := e.waitFor(ctx, 5*time.Minute, func(ctx context.Context) bool {
		return exec.CommandContext(ctx, "ssh", e.sshArgs("true")...).Run() == nil
	}); err != nil {
		return fmt.Errorf("dev VM did not come up (see %s): %w", e.dev("vm.log"), err)
	}
	e.step("wait for the gateway and portal")
	if err := e.waitFor(ctx, 5*time.Minute, func(ctx context.Context) bool {
		return exec.CommandContext(ctx, "ssh", e.sshArgs("systemctl is-active --quiet loftbox-gateway && systemctl is-active --quiet loftbox-portal")...).Run() == nil
	}); err != nil {
		return fmt.Errorf("dev VM services did not come up (see %s): %w", e.dev("vm.log"), err)
	}
	if err := e.waitFor(ctx, time.Minute, func(ctx context.Context) bool { return devHealthz(ctx) == nil }); err != nil {
		return fmt.Errorf("portal did not answer /healthz: %w", err)
	}
	printLines(e.stdout, devUpLines(pid))
	printLines(e.stdout, devHostsAdvice(ctx))
	return nil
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

func runDown(ctx context.Context, e *env, args []string) error {
	if len(args) != 0 {
		return errors.New("usage: loftdev down")
	}
	pid, ok := e.devPID()
	if !ok {
		fmt.Fprintln(e.stdout, "dev VM is not running")
		return nil
	}
	_ = exec.CommandContext(ctx, "ssh", e.sshArgs("systemctl", "poweroff")...).Run()
	if err := e.waitFor(ctx, time.Minute, func(context.Context) bool { return syscall.Kill(pid, 0) != nil }); err != nil {
		if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil {
			return fmt.Errorf("kill VM: %w", err)
		}
	}
	return os.Remove(e.dev("vm.pid"))
}

func runStatus(ctx context.Context, e *env, args []string) error {
	if len(args) != 0 {
		return errors.New("usage: loftdev status")
	}
	pid, ok := e.devPID()
	if !ok {
		fmt.Fprintln(e.stdout, "dev VM: stopped (run loftdev up)")
		printLines(e.stdout, devHostsAdvice(ctx))
		return nil
	}
	units := e.sshOutput(ctx, append([]string{"systemctl", "is-active"}, devUnits...)...)
	slots := e.sshOutput(ctx, "systemctl", "list-units", "--no-legend", "--plain", "microvm@*")
	healthz := "ok"
	healthErr := devHealthz(ctx)
	if healthErr != nil {
		healthz = "failing"
	}
	printLines(e.stdout, devStatusLines(pid, units, slots, healthz))
	printLines(e.stdout, devHostsAdvice(ctx))
	if healthErr != nil {
		return fmt.Errorf("%w (see %s; restart with loftdev down && loftdev up)", healthErr, e.dev("vm.log"))
	}
	return nil
}

func (e *env) sshOutput(ctx context.Context, args ...string) string {
	c := exec.CommandContext(ctx, "ssh", e.sshArgs(args...)...)
	c.Dir = e.root
	c.Stderr = e.stderr
	out, _ := c.Output()
	return string(out)
}

func devHealthz(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, devPortal+"/healthz", nil)
	if err != nil {
		return err
	}
	req.Host = "portal.loftbox.localhost:8080"
	resp, err := httpx.Client(5 * time.Second).Do(req)
	if err != nil {
		return fmt.Errorf("portal: %w", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") == "" {
		return fmt.Errorf("portal /healthz: %d", resp.StatusCode)
	}
	return nil
}

func runSSH(ctx context.Context, e *env, args []string) error {
	if _, ok := e.devPID(); !ok {
		return errors.New("dev VM is not running (run loftdev up)")
	}
	c := e.cmd(ctx, e.root, "ssh", e.sshArgs(args...)...)
	c.Stdin = os.Stdin
	return c.Run()
}

const upUsage = "up [--deepseek-key-file path]"

func parseUp(args []string) (string, string, error) {
	fs := flag.NewFlagSet("up", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	key := fs.String("deepseek-key-file", "", "Use real DeepSeek with one workspace slot")
	if err := fs.Parse(args); err != nil || fs.NArg() != 0 {
		return "", "", fmt.Errorf("usage: loftdev %s", upUsage)
	}
	supplied := false
	fs.Visit(func(f *flag.Flag) { supplied = supplied || f.Name == "deepseek-key-file" })
	if supplied && strings.TrimSpace(*key) == "" {
		return "", "", errors.New("deepseek-key-file requires a nonempty path")
	}
	attr := devVMAttr
	if *key != "" {
		attr = ".#nixosConfigurations.dev-deepseek.config.system.build.vm"
	}
	return *key, attr, nil
}

func stageDeepSeekKey(source, destination string) error {
	key, err := secret.ReadFile(source)
	if err != nil {
		return fmt.Errorf("DeepSeek credential: %w", err)
	}
	f, err := os.OpenFile(destination, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	_, err = key.WriteTo(f)
	closeErr := f.Close()
	return errors.Join(err, closeErr)
}
