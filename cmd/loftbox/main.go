package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"loftbox/gateway"
	"loftbox/internal/host/egressproxy"
	"loftbox/internal/host/portal"
	"loftbox/internal/host/slotvm"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

const usage = `usage: loftbox <command> [flags]

operator commands:
  init      [-f loftbox.yaml]   write a starter deployment config
  deploy    [-f loftbox.yaml]   install or update the host described by the config
  rollback  [-f loftbox.yaml]   switch the host back to its previous generation

host services (run by systemd on the host):
  portal | gateway | egress-proxy | secrets | qemu-args`

func main() {
	if len(os.Args) == 2 && (os.Args[1] == "--help" || os.Args[1] == "help" || os.Args[1] == "-h") {
		fmt.Println(usage)
		return
	}
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	commands := map[string]func(context.Context, *slog.Logger, []string) error{
		"portal":       runPortal,
		"gateway":      runGateway,
		"egress-proxy": runEgress,
		"init":         operatorCommand(runInit),
		"deploy":       operatorCommand(runDeploy),
		"rollback":     operatorCommand(runRollback),
		"secrets":      runSecrets,
		"qemu-args":    runQemuArgs,
	}
	run, ok := commands[os.Args[1]]
	if !ok {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err := run(ctx, log, os.Args[2:]); err != nil && !errors.Is(err, context.Canceled) {
		log.Error(os.Args[1], "err", err)
		os.Exit(1)
	}
}

func configFlag(name string, args []string, def string) (string, error) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	path := fs.String("config", def, "config file")
	if err := fs.Parse(args); err != nil {
		return "", err
	}
	return *path, nil
}

func listen(ctx context.Context, s string) (net.Listener, error) {
	b, err := addr.Parse(s)
	if err != nil {
		return nil, err
	}
	return addr.Listen(ctx, b)
}

func serveAll(servers ...func() error) error {
	errc := make(chan error, len(servers))
	for _, s := range servers {
		go func() { errc <- s() }()
	}
	var errs []error
	for range servers {
		if err := <-errc; err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func runPortal(ctx context.Context, log *slog.Logger, args []string) error {
	path, err := configFlag("portal", args, "/etc/loftbox/portal.json")
	if err != nil {
		return err
	}
	cfg, err := portal.LoadConfig(path)
	if err != nil {
		return err
	}
	srv, err := portal.New(ctx, cfg, portal.Deps{
		Units: portal.Systemctl{}, Imager: portal.Mkfs{}, Prober: portal.HTTPProber{Client: httpx.Client(3 * time.Second)},
		Log: log, Web: portal.Web(),
	})
	if err != nil {
		return err
	}
	defer srv.Close()
	ln, err := listen(ctx, cfg.Listen)
	if err != nil {
		return err
	}
	go srv.Run(ctx, 15*time.Second)
	log.Info("portal serving", "listen", cfg.Listen, "capacity", cfg.Capacity)
	return httpx.Serve(ctx, ln, srv.Handler())
}

func runGateway(ctx context.Context, log *slog.Logger, args []string) error {
	path, err := configFlag("gateway", args, "/etc/loftbox/gateway.json")
	if err != nil {
		return err
	}
	cfg, err := gateway.LoadConfig(path)
	if err != nil {
		return err
	}
	gw, err := gateway.New(ctx, cfg, gateway.Options{Log: log})
	if err != nil {
		return err
	}
	defer gw.Close()
	control, err := listen(ctx, cfg.Control)
	if err != nil {
		return err
	}
	servers := []func() error{func() error { return httpx.Serve(ctx, control, gw.Control()) }}
	var binds []addr.Bind
	for n := range cfg.Slots {
		binds = append(binds, addr.TAPHost(addr.Slot(n), addr.InferenceListen))
	}
	if cfg.InferenceLoopback != "" {
		b, err := addr.Parse(cfg.InferenceLoopback)
		if err != nil {
			return err
		}
		binds = append(binds, b)
	}
	for _, b := range binds {
		ln, err := addr.Listen(ctx, b)
		if err != nil {
			return err
		}
		servers = append(servers, func() error { return httpx.Serve(ctx, ln, gw.Inference()) })
	}
	log.Info("gateway serving", "control", cfg.Control, "inference", len(binds))
	return serveAll(servers...)
}

func runEgress(ctx context.Context, log *slog.Logger, args []string) error {
	path, err := configFlag("egress-proxy", args, "/etc/loftbox/egress.json")
	if err != nil {
		return err
	}
	cfg, err := egressproxy.LoadConfig(path)
	if err != nil {
		return err
	}
	token, err := secret.ReadFile(cfg.TokenFile)
	if err != nil {
		return err
	}
	idKey, err := secret.ReadFile(cfg.IdentityKeyFile)
	if err != nil {
		return err
	}
	audit, err := os.OpenFile(cfg.Audit, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return fmt.Errorf("audit log: %w", err)
	}
	defer audit.Close()
	policy := egressproxy.NewGatewayPolicy(cfg.GatewayControl, token, httpx.Client(5*time.Second))
	go policy.Run(ctx, 30*time.Second, func(err error) { log.Warn("egress policy refresh", "err", err) })
	var resolver net.Resolver
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	pcfg := egressproxy.Config{
		Policy: policy, Slots: egressproxy.SlotBindings(cfg.SlotsDir), IdentityKey: idKey, Audit: audit,
		Resolver: &resolver, Dialer: dialer, HostAddrs: egressproxy.HostAddrs, Log: log,
	}
	var binds []addr.Bind
	for n := range cfg.Slots {
		binds = append(binds, addr.TAPHost(addr.Slot(n), addr.EgressPort))
	}
	if cfg.Loopback != "" {
		b, err := addr.Parse(cfg.Loopback)
		if err != nil {
			return err
		}
		binds = append(binds, b)
		if cfg.LoopbackSlot != nil {
			s := addr.Slot(*cfg.LoopbackSlot)
			pcfg.DefaultSlot = &s
		}
	}
	log.Info("egress proxy serving", "listeners", len(binds))
	return egressproxy.Serve(ctx, egressproxy.New(pcfg), binds)
}

func runSecrets(ctx context.Context, log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("secrets", flag.ContinueOnError)
	dir := fs.String("dir", "/etc/loftbox/secrets", "secrets directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := os.MkdirAll(*dir, 0o700); err != nil {
		return fmt.Errorf("secrets dir: %w", err)
	}
	for _, name := range []string{"gateway-admin.token", "egress-policy.token", "egress-identity.key"} {
		path := filepath.Join(*dir, name)
		if _, err := os.Stat(path); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("stat %s: %w", path, err)
		}
		v, err := secret.Generate(32)
		if err != nil {
			return err
		}
		if err := v.WriteFile(path, 0o600); err != nil {
			return fmt.Errorf("write %s: %w", path, err)
		}
		log.Info("generated secret", "name", name)
	}
	return nil
}

func runQemuArgs(_ context.Context, _ *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("qemu-args", flag.ContinueOnError)
	slots := fs.String("slots", "/var/lib/loftbox/slots", "slot directories")
	if err := fs.Parse(args); err != nil {
		return err
	}
	wd, err := os.Getwd()
	if err != nil {
		return fmt.Errorf("working directory: %w", err)
	}
	slot, err := addr.SlotFromName(filepath.Base(wd))
	if err != nil {
		return fmt.Errorf("qemu-args runs in the microvm state directory of a slot: %w", err)
	}
	out, err := slotvm.Args(slot, *slots)
	if err != nil {
		return err
	}
	_, err = fmt.Println(strings.Join(out, " "))
	return err
}
