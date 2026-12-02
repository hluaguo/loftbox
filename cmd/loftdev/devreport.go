package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"strings"
	"time"
)

const (
	devPortalURL     = "http://portal.loftbox.localhost:8080"
	devWSURL         = "http://ws.loftbox.localhost:8080"
	devPassword      = "loftbox"
	devPortalHost    = "portal.loftbox.localhost"
	devWorkspaceHost = "ws.loftbox.localhost"
	devSignInUsers   = "alice, bob, carol @loftbox.test (password " + devPassword + ")"
	devResolveWithin = 2 * time.Second
)

var devUnits = []string{"loftbox-portal", "loftbox-gateway", "loftbox-egress", "loftbox-stub-provider", "caddy", "dex"}

type devLookup func(ctx context.Context, host string) ([]string, error)

func printLines(w io.Writer, lines []string) {
	for _, line := range lines {
		fmt.Fprintln(w, line)
	}
}

func devHeader(pid int) []string {
	return []string{
		fmt.Sprintf("dev VM: running (pid %d)", pid),
		"portal:    " + devPortalURL,
		"workspace: " + devWSURL,
	}
}

func devSignIn() []string {
	return []string{
		"sign in:   " + devSignInUsers,
		"the URLs are <name>.localhost:8080, served by the dev host VM; loftdev ssh opens a shell in it",
	}
}

func devUpLines(pid int) []string {
	return append(devHeader(pid), devSignIn()...)
}

func devStatusLines(pid int, units string, slots string, healthz string) []string {
	out := devHeader(pid)
	out = append(out, devUnitLines(units)...)
	out = append(out, devSlotLines(slots)...)
	out = append(out, "portal /healthz: "+healthz)
	return append(out, devSignIn()...)
}

func devUnitLines(raw string) []string {
	states := strings.Split(strings.TrimSuffix(raw, "\n"), "\n")
	out := make([]string, 0, len(devUnits))
	for i, name := range devUnits {
		state := "unknown"
		if i < len(states) && strings.TrimSpace(states[i]) != "" {
			state = strings.TrimSpace(states[i])
		}
		out = append(out, "  "+name+": "+state)
	}
	return out
}

func devSlotLines(raw string) []string {
	lines := []string{"microvm@slot-*:"}
	empty := true
	for _, line := range strings.Split(raw, "\n") {
		if line = strings.TrimSpace(line); line == "" {
			continue
		}
		lines = append(lines, "  "+line)
		empty = false
	}
	if empty {
		return append(lines, "  no slots running (a tenant starts one when it wakes)")
	}
	return lines
}

func hostsAdvice(ctx context.Context, lookup devLookup) []string {
	var missing []string
	for _, host := range []string{devPortalHost, devWorkspaceHost} {
		if _, err := lookup(ctx, host); err != nil {
			missing = append(missing, host)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	lines := []string{fmt.Sprintf("this host cannot resolve %s; for curl and other non-Chromium clients add to /etc/hosts:", strings.Join(missing, " or "))}
	for _, host := range []string{devPortalHost, devWorkspaceHost} {
		lines = append(lines, "  127.0.0.1 "+host)
	}
	return lines
}

func devHostsAdvice(ctx context.Context) []string {
	ctx, cancel := context.WithTimeout(ctx, devResolveWithin)
	defer cancel()
	return hostsAdvice(ctx, net.DefaultResolver.LookupHost)
}
