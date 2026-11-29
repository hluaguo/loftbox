package main

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
)

func TestDevUpLinesDescribeEveryEndpoint(t *testing.T) {
	got := strings.Join(devUpLines(4242), "\n")
	for _, want := range []string{
		"dev VM: running (pid 4242)",
		devPortalURL,
		devAdminURL,
		devWSURL,
		"sign in:   admin, alice, bob, carol @loftbox.test (password loftbox)",
		"<name>.localhost:8080",
		"loftdev ssh",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("devUpLines is missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "127.0.0.1") || strings.Contains(got, "/etc/hosts") {
		t.Fatalf("devUpLines carries the hosts advice:\n%s", got)
	}
}

func TestDevStatusLinesOrderAndContent(t *testing.T) {
	lines := devStatusLines(4242, "active\nactive\ninactive\nactive\nactive\nfailed\n", "", "ok")
	got := strings.Join(lines, "\n")
	wantOrder := []string{
		"dev VM: running (pid 4242)",
		devPortalURL,
		devAdminURL,
		devWSURL,
		"  loftbox-portal: active",
		"  loftbox-gateway: active",
		"  loftbox-egress: inactive",
		"  loftbox-stub-provider: active",
		"  caddy: active",
		"  dex: failed",
		"microvm@slot-*:",
		"no slots running",
		"portal /healthz: ok",
		"sign in:   ",
		"<name>.localhost:8080",
	}
	at := 0
	for _, want := range wantOrder {
		next := strings.Index(got[at:], want)
		if next < 0 {
			t.Fatalf("devStatusLines out of order, missing %q after byte %d:\n%s", want, at, got)
		}
		at += next
	}
}

func TestDevStatusLinesListSlots(t *testing.T) {
	raw := "microvm@slot-1.service loaded active running loftbox tenant slot 1\n\nmicrovm@slot-3.service loaded inactive dead loftbox tenant slot 3\n"
	got := strings.Join(devStatusLines(7, "active\nactive\nactive\nactive\nactive\nactive\n", raw, "ok"), "\n")
	for _, want := range []string{"microvm@slot-1.service", "microvm@slot-3.service"} {
		if !strings.Contains(got, "  "+want) {
			t.Fatalf("devStatusLines is missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "no slots running") {
		t.Fatalf("devStatusLines claimed no slots with two listed:\n%s", got)
	}
}

func TestDevUnitLinesKeepSixUnitsWhenOutputIsShort(t *testing.T) {
	lines := devUnitLines("")
	if len(lines) != len(devUnits) {
		t.Fatalf("devUnitLines returned %d lines for six units: %q", len(lines), lines)
	}
	for _, line := range lines {
		if !strings.Contains(line, "unknown") {
			t.Fatalf("devUnitLines invented a state: %q", lines)
		}
	}
}

func TestHostsAdviceWhenResolutionFails(t *testing.T) {
	lookup := func(_ context.Context, host string) ([]string, error) {
		return nil, errors.New("no such host")
	}
	lines := hostsAdvice(context.Background(), lookup)
	got := strings.Join(lines, "\n")
	if len(lines) != 3 {
		t.Fatalf("hostsAdvice should be one lead line and two /etc/hosts lines, got %d:\n%s", len(lines), got)
	}
	for _, want := range []string{devPortalHost, devWorkspaceHost, "/etc/hosts"} {
		if !strings.Contains(lines[0], want) {
			t.Fatalf("hostsAdvice lead line is missing %q: %q", want, lines[0])
		}
	}
	if !strings.Contains(got, "127.0.0.1 "+devPortalHost) || !strings.Contains(got, "127.0.0.1 "+devWorkspaceHost) {
		t.Fatalf("hostsAdvice is missing an /etc/hosts entry:\n%s", got)
	}
	if strings.Count(got, "/etc/hosts") != 1 {
		t.Fatalf("hostsAdvice repeats itself:\n%s", got)
	}
}

func TestHostsAdviceWhenOneNameFails(t *testing.T) {
	lookup := func(_ context.Context, host string) ([]string, error) {
		if host == devWorkspaceHost {
			return nil, errors.New("no such host")
		}
		return []string{"127.0.0.1"}, nil
	}
	lines := hostsAdvice(context.Background(), lookup)
	if len(lines) != 3 {
		t.Fatalf("hostsAdvice for one missing name: %q", lines)
	}
	if !strings.Contains(lines[0], devWorkspaceHost) || strings.Contains(lines[0], devPortalHost) {
		t.Fatalf("hostsAdvice named the wrong host: %q", lines[0])
	}
	if !strings.Contains(strings.Join(lines, "\n"), "127.0.0.1 "+devPortalHost) {
		t.Fatalf("hostsAdvice dropped the resolving name's entry: %q", lines)
	}
}

func TestHostsAdviceSilentWhenBothResolve(t *testing.T) {
	lookup := func(_ context.Context, host string) ([]string, error) {
		return []string{"127.0.0.1"}, nil
	}
	if lines := hostsAdvice(context.Background(), lookup); len(lines) != 0 {
		t.Fatalf("hostsAdvice printed %q although both names resolve", lines)
	}
}

func TestPrintLinesWritesOnce(t *testing.T) {
	var out bytes.Buffer
	printLines(&out, append(devUpLines(9), hostsAdvice(context.Background(), func(context.Context, string) ([]string, error) {
		return nil, errors.New("no such host")
	})...))
	got := out.String()
	if strings.Count(got, "127.0.0.1 "+devPortalHost) != 1 {
		t.Fatalf("hosts advice printed more than once:\n%s", got)
	}
	if strings.Count(got, "dev VM: running") != 1 {
		t.Fatalf("report printed more than once:\n%s", got)
	}
}
