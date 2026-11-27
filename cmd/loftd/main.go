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
	"strings"
	"syscall"
	"time"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: loftd setup|serve [flags]")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	var err error
	switch os.Args[1] {
	case "setup":
		err = setup.Run(setup.DefaultPaths(), setup.SystemOps())
	case "serve":
		err = serve(ctx, log, os.Args[2:])
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		log.Error("loftd", "err", err)
		os.Exit(1)
	}
}

func serve(ctx context.Context, log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	listen := fs.String("listen", addr.Guest(addr.LoftdPort).String(), "inbound listener")
	gateListen := fs.String("gate", addr.Loopback(addr.CuaGatePort).String(), "computer-use gate listener")
	run := fs.String("run", "/run/loft", "runtime dir written by loft-setup")
	workspace := fs.String("workspace", "/var/lib/loft/workspace", "workspace root")
	state := fs.String("state", "/var/lib/loft", "tenant volume")
	agent := fs.String("agent", addr.Loopback(addr.AgentPort).URL(), "agent URL")
	cua := fs.String("cua", addr.Loopback(addr.CuaPort).URL(), "cua-computer-server URL")
	socket := fs.String("vnc", "/run/loft/vnc.sock", "Xvnc unix socket")
	allow := fs.String("allow", "observe,input", "computer-use kinds to allow")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := setup.LoadLoftd(*run)
	if err != nil {
		return err
	}
	root, err := confined.Open(*workspace)
	if err != nil {
		return err
	}
	defer root.Close()
	actions, err := os.OpenFile(*state+"/actions.jsonl", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return fmt.Errorf("actions log: %w", err)
	}
	defer actions.Close()
	var kinds []loftd.Kind
	for _, k := range strings.Split(*allow, ",") {
		if k = strings.TrimSpace(k); k != "" {
			kinds = append(kinds, loftd.Kind(k))
		}
	}
	control := &loftd.Control{}
	client := httpx.Client(30 * time.Second)
	srv, err := loftd.New(loftd.Config{
		Tenant: cfg.Identity.Tenant, Key: cfg.Key, Agent: *agent, Cua: *cua, Workspace: root,
		Desktop: &loftd.Desktop{Socket: *socket, Control: control, Clock: clock.Real{}},
		Viewer:  loftd.Viewer(), Disk: loftd.StatfsDisk{Path: *state}, Client: client, Log: log,
	})
	if err != nil {
		return err
	}
	gate := &loftd.Gate{Allow: kinds, Control: control, Upstream: *cua, Client: httpx.Streaming(httpx.StreamIdleTimeout), Log: actions, Clock: clock.Real{}}
	mainLn, err := bind(ctx, *listen)
	if err != nil {
		return err
	}
	gateLn, err := bind(ctx, *gateListen)
	if err != nil {
		return err
	}
	errc := make(chan error, 2)
	go func() { errc <- httpx.Serve(ctx, mainLn, srv.Handler()) }()
	go func() { errc <- httpx.Serve(ctx, gateLn, gate.Handler()) }()
	log.Info("loftd serving", "listen", *listen, "gate", *gateListen, "tenant", cfg.Identity.Tenant)
	return errors.Join(<-errc, <-errc)
}

func bind(ctx context.Context, s string) (net.Listener, error) {
	b, err := addr.Parse(s)
	if err != nil {
		return nil, err
	}
	return addr.Listen(ctx, b)
}
