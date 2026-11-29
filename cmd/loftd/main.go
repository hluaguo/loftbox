package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/loftd"
	"loftbox/internal/guest/mcpsrv"
	"loftbox/internal/guest/pty"
	"loftbox/internal/guest/setup"
	"loftbox/internal/guest/vault"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: loftd setup|serve|computer-mcp|pty|vault [flags]")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	var err error
	switch os.Args[1] {
	case "setup":
		err = setup.Run(setup.DefaultPaths(), setup.Chown)
	case "serve":
		err = serve(ctx, log, os.Args[2:])
	case "computer-mcp":
		err = runComputerMCP(ctx, os.Args[2:])
	case "pty":
		err = runPTY(ctx, os.Args[2:])
	case "vault":
		err = runVault(ctx, os.Args[2:])
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		log.Error("loftd", "err", err)
		os.Exit(1)
	}
}

func runComputerMCP(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("computer-mcp", flag.ContinueOnError)
	gate := fs.String("gate", addr.Loopback(addr.CuaGatePort).URL(), "computer-use gate URL")
	if err := fs.Parse(args); err != nil {
		return err
	}
	return mcpsrv.Run(ctx, os.Stdin, os.Stdout, *gate, httpx.Client(30*time.Second))
}

func runPTY(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("pty", flag.ContinueOnError)
	shell := fs.String("shell", defaultShell(), "shell executable")
	execMode := fs.Bool("exec", false, "run the command after the flags with the arguments in the first frame")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *execMode {
		return pty.RunExec(ctx, os.Stdin, os.Stdout, fs.Args())
	}
	return pty.Run(ctx, os.Stdin, os.Stdout, *shell)
}

func runVault(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("vault", flag.ContinueOnError)
	agents := fs.String("agents", "/run/loft/agents.json", "runtime agents written by loft-setup")
	if err := fs.Parse(args); err != nil {
		return err
	}
	sys, err := vault.NewSystem()
	if err != nil {
		return err
	}
	h := &vault.Helper{Paths: vault.DefaultPaths(), AgentsFile: *agents, System: sys}
	return h.Serve(ctx, struct {
		io.Reader
		io.Writer
	}{os.Stdin, os.Stdout})
}

func defaultShell() string {
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh
	}
	if info, err := os.Stat("/run/current-system/sw/bin/bash"); err == nil && !info.IsDir() {
		return "/run/current-system/sw/bin/bash"
	}
	return "/bin/sh"
}

func serve(ctx context.Context, log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	listen := fs.String("listen", addr.Guest(addr.LoftdPort).String(), "inbound listener")
	gateListen := fs.String("gate", addr.Loopback(addr.CuaGatePort).String(), "computer-use gate listener")
	run := fs.String("run", "/run/loft", "runtime dir written by loft-setup")
	workspace := fs.String("workspace", "/var/lib/loft/workspace", "workspace root")
	state := fs.String("state", "/var/lib/loft", "tenant volume")
	sessions := fs.String("sessions", "/var/lib/loft/sessions", "ACP sessions root")
	term := fs.String("term", "/run/loft/terminal.sock", "terminal PTY unix socket")
	vaultSock := fs.String("vault", "/run/loft/vault.sock", "vault helper unix socket")
	connectorsFile := fs.String("connectors", "", "admin-provided stdio MCP connectors JSON")
	self := fs.String("self", "", "path to loftd binary for computer-mcp")
	cua := fs.String("cua", addr.Loopback(addr.CuaPort).URL(), "cua-computer-server URL")
	wakeDir := fs.String("computer-wake-dir", "", "systemd desktop activation directory")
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
	sessRoot, err := confined.Open(*sessions)
	if err != nil {
		return fmt.Errorf("sessions root: %w", err)
	}
	defer sessRoot.Close()
	sessStore, err := acp.NewSessionStore(sessRoot)
	if err != nil {
		return err
	}
	selfBin := *self
	if selfBin == "" {
		selfBin, err = os.Executable()
		if err != nil {
			return fmt.Errorf("executable path: %w", err)
		}
	}
	gateURL := *gateListen
	if !strings.Contains(gateURL, "://") {
		gateURL = "http://" + gateURL
	}
	stateRoot, err := confined.Open(*state)
	if err != nil {
		return fmt.Errorf("state root: %w", err)
	}
	defer stateRoot.Close()
	actions, err := loftd.OpenActionsLog(stateRoot, "actions.jsonl", loftd.MaxActionsBytes)
	if err != nil {
		return fmt.Errorf("actions log: %w", err)
	}
	var kinds []loftd.Kind
	for _, k := range strings.Split(*allow, ",") {
		if k = strings.TrimSpace(k); k != "" {
			kinds = append(kinds, loftd.Kind(k))
		}
	}
	servers := []acp.McpServer{{
		Name:    "computer",
		Command: selfBin,
		Args:    []string{"computer-mcp", "-gate", gateURL},
		Env:     []acp.EnvVar{},
	}}
	var connectors []struct {
		loftd.Connector
		Command string
		Args    []string
	}
	var available []loftd.Connector
	if *connectorsFile != "" {
		raw, err := os.ReadFile(*connectorsFile)
		if err != nil {
			return fmt.Errorf("read connectors: %w", err)
		}
		if err := json.Unmarshal(raw, &connectors); err != nil {
			return fmt.Errorf("decode connectors: %w", err)
		}
		for _, connector := range connectors {
			servers = append(servers, acp.McpServer{Name: connector.Name, Command: connector.Command, Args: connector.Args})
			available = append(available, connector.Connector)
		}
	}
	control := &loftd.Control{}
	mgr, err := acp.NewManager(ctx, acp.Config{
		Agents:       cfg.Agents.Agents,
		DefaultAgent: cfg.Agents.DefaultAgent,
		WorkspaceDir: *workspace,
		McpServers:   servers,
		Sessions:     sessStore,
		Clock:        clock.Real{},
		Log:          log,
		OnInput:      control.Input,
		Vault:        vault.Control{Paths: vault.DefaultPaths(), Client: vault.Client{Socket: *vaultSock}},
	})
	if err != nil {
		return err
	}
	termHandler := &pty.Terminal{
		Socket:  *term,
		OnInput: control.Input,
		Clock:   clock.Real{},
	}
	client := httpx.Client(30 * time.Second)
	desktop := &loftd.Desktop{Socket: *socket, Control: control, Clock: clock.Real{}}
	srv, err := loftd.New(loftd.Config{
		Routines:   loftd.NewRoutineStore(sessRoot),
		Tenant:     cfg.Identity.Tenant,
		Connectors: available,
		Account: loftd.Account{
			Tenant: cfg.Identity.Tenant,
			Email:  cfg.Identity.Email,
			Name:   cfg.Identity.Name,
			Role:   cfg.Identity.Role,
			Portal: cfg.Identity.Portal,
			Slot:   cfg.Identity.Slot,
		},
		Key:         cfg.Key,
		Cua:         *cua,
		Workspace:   root,
		ACP:         mgr,
		Terminal:    termHandler,
		WorkspaceUI: loftd.WorkspaceUI(),
		Desktop:     desktop,
		Viewer:      loftd.Viewer(),
		Disk:        loftd.StatfsDisk{Path: *state},
		Client:      client,
		Log:         log,
	})
	if err != nil {
		return err
	}
	gate := &loftd.Gate{Allow: kinds, Control: control, Upstream: *cua, Client: httpx.Streaming(httpx.StreamIdleTimeout), Log: actions, Clock: clock.Real{}}
	if *wakeDir != "" {
		root, err := confined.Open(*wakeDir)
		if err != nil {
			return fmt.Errorf("open desktop activation directory: %w", err)
		}
		defer root.Close()
		gate.WakeDir = root
		desktop.WakeDir = root
	}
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
