package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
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
	devSSHPort            = "2222"
	devPortal             = "http://127.0.0.1:8080"
	devUpUsage            = "up [--deepseek]"
	devDeepSeekCredential = "/run/loftdev/provider-deepseek"
)

type devProfile string

const (
	devOffline  devProfile = "dev"
	devDeepSeek devProfile = "dev-deepseek"
)

func devUpProfile(args []string) (devProfile, error) {
	if len(args) == 0 {
		return devOffline, nil
	}
	if len(args) == 1 && (args[0] == "--deepseek" || args[0] == "-deepseek") {
		return devDeepSeek, nil
	}
	return "", errors.New("usage: loftdev " + devUpUsage)
}

func (p devProfile) vmAttr() string {
	return ".#nixosConfigurations." + string(p) + ".config.system.build.vm"
}

func (p devProfile) providerKey(root string) (secret.Value, error) {
	if p == devDeepSeek {
		return readDeepSeekKey(root)
	}
	return secret.Value{}, nil
}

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
	profile, err := devUpProfile(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	key, err := profile.providerKey(e.root)
	if err != nil {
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
	e.step("build the dev host VM (" + string(profile) + ")")
	if err := e.nixRun(ctx, "build", "--out-link", e.dev("vm"), profile.vmAttr()); err != nil {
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
	vm.Env = append(withoutDeepSeekKey(os.Environ()), "NIX_DISK_IMAGE="+e.dev("disk.qcow2"), "LOFTDEV_SHARE="+e.dev("share"))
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
	if profile == devDeepSeek {
		e.step("start the live DeepSeek gateway and enable " + deepSeekModel + " for demo tenants")
		if err := e.startDevDeepSeek(ctx, key); err != nil {
			return err
		}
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
	if profile == devDeepSeek {
		fmt.Fprintln(e.stdout, "model:     "+deepSeekModel+" (live DeepSeek; requests are billed)")
	}
	printLines(e.stdout, devHostsAdvice(ctx))
	return nil
}

func (e *env) startDevDeepSeek(ctx context.Context, key secret.Value) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	c, err := e.devDeepSeekSSH(ctx, key)
	if err != nil {
		return err
	}
	if err := c.Run(); err != nil {
		return fmt.Errorf("bootstrap DeepSeek in the dev host: %w (inspect loftdev-deepseek-models.service and loftbox-gateway.service with loftdev ssh)", err)
	}
	return nil
}

func (e *env) devDeepSeekSSH(ctx context.Context, key secret.Value) (*exec.Cmd, error) {
	if key.IsZero() {
		return nil, errors.New("missing DeepSeek credential")
	}
	var body bytes.Buffer
	if _, err := key.WriteTo(&body); err != nil {
		return nil, err
	}
	command := "umask 077 && install -d -m 0700 /run/loftdev && cat > " + devDeepSeekCredential + ".tmp && test -s " + devDeepSeekCredential + ".tmp && chmod 0600 " + devDeepSeekCredential + ".tmp && mv " + devDeepSeekCredential + ".tmp " + devDeepSeekCredential + " && systemctl start loftbox-portal.service"
	args := append([]string{"-T"}, e.sshArgs(command)...)
	c := e.cmd(ctx, e.root, "ssh", args...)
	c.Stdin = &body
	c.Env = withoutDeepSeekKey(os.Environ())
	return c, nil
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
