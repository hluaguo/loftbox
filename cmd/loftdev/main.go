package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
)

type command struct {
	usage string
	run   func(ctx context.Context, env *env, args []string) error
}

var commands = map[string]command{
	"lint":     {"lint [--only go|web]", runLint},
	"check":    {"check [host [-real]]", runCheck},
	"gen":      {"gen prices -from <pi-ai package dir> [-check]", runGen},
	"slots":    {"slots [-n 254]", runSlots},
	"up":       {"up", runUp},
	"down":     {"down", runDown},
	"status":   {"status", runStatus},
	"ssh":      {"ssh [command...]", runSSH},
	"init":     {"init -ssh root@host -domain loft.example.com [-name prod]", runInit},
	"deploy":   {"deploy [-name prod]", runDeploy},
	"rollback": {"rollback [-name prod]", runRollback},
	"secrets":  {"secrets set <name> [-name prod]", runSecrets},
}

func usage() string {
	names := make([]string, 0, len(commands))
	for name := range commands {
		names = append(names, name)
	}
	sort.Strings(names)
	lines := []string{"usage: loftdev <command>"}
	for _, name := range names {
		lines = append(lines, "  loftdev "+commands[name].usage)
	}
	return strings.Join(lines, "\n")
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage())
		os.Exit(2)
	}
	cmd, ok := commands[os.Args[1]]
	if !ok {
		fmt.Fprintln(os.Stderr, usage())
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	e, err := newEnv()
	if err == nil {
		err = cmd.run(ctx, e, os.Args[2:])
	}
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			fmt.Fprintln(os.Stderr, "loftdev:", err)
		}
		os.Exit(1)
	}
}
