package main

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
)

type fakeDeployRunner struct {
	remoteFn func(command []string) ([]byte, error)
	nixCalls [][]string
	steps    []string
}

func (f *fakeDeployRunner) remote(_ context.Context, _ string, _ []byte, command ...string) ([]byte, error) {
	return f.remoteFn(command)
}

func (f *fakeDeployRunner) nixRun(_ context.Context, args ...string) error {
	f.nixCalls = append(f.nixCalls, args)
	return nil
}

func (f *fakeDeployRunner) step(name string) {
	f.steps = append(f.steps, name)
}

func TestDeployHostRebuildExisting(t *testing.T) {
	f := &fakeDeployRunner{
		remoteFn: func(cmd []string) ([]byte, error) {
			if strings.Join(cmd, " ") == "test -d /etc/loftbox" {
				return nil, nil
			}
			return nil, errors.New("unexpected remote call: " + strings.Join(cmd, " "))
		},
	}
	if err := deployHost(t.Context(), f, "/repo", "/repo/deploy/prod#host", "root@host"); err != nil {
		t.Fatal(err)
	}
	if len(f.nixCalls) != 1 || f.nixCalls[0][3] != "nixpkgs#nixos-rebuild" {
		t.Fatalf("expected nixos-rebuild switch, got %v", f.nixCalls)
	}
}

func TestDeployHostFreshInstalls(t *testing.T) {
	f := &fakeDeployRunner{
		remoteFn: func(cmd []string) ([]byte, error) {
			switch strings.Join(cmd, " ") {
			case "test -d /etc/loftbox":
				return nil, errors.New("missing")
			case "lsblk -nr -o LABEL":
				return []byte("\nefi\nloftbox-data-bak\n"), nil
			default:
				return nil, errors.New("unexpected command")
			}
		},
	}
	if err := deployHost(t.Context(), f, "/repo", "/repo/deploy/prod#host", "root@host"); err != nil {
		t.Fatal(err)
	}
	if len(f.nixCalls) != 1 || f.nixCalls[0][1] != nixosAnywhere {
		t.Fatalf("expected nixos-anywhere call, got %v", f.nixCalls)
	}
}

func TestDeployHostRefusesExistingDataDisk(t *testing.T) {
	f := &fakeDeployRunner{
		remoteFn: func(cmd []string) ([]byte, error) {
			switch strings.Join(cmd, " ") {
			case "test -d /etc/loftbox":
				return nil, errors.New("missing")
			case "lsblk -nr -o LABEL":
				return []byte("efi\nloftbox-data\n"), nil
			default:
				return nil, errors.New("unexpected command")
			}
		},
	}
	err := deployHost(t.Context(), f, "/repo", "/repo/deploy/prod#host", "root@host")
	if err == nil || !strings.Contains(err.Error(), dataDiskLabel) {
		t.Fatalf("expected error mentioning %q, got %v", dataDiskLabel, err)
	}
	if len(f.nixCalls) != 0 {
		t.Fatalf("expected zero nixRun calls on refusal, got %v", f.nixCalls)
	}
}

func TestDeployHostFailsClosedOnProbeError(t *testing.T) {
	f := &fakeDeployRunner{
		remoteFn: func(cmd []string) ([]byte, error) {
			return nil, errors.New("ssh unreachable")
		},
	}
	err := deployHost(t.Context(), f, "/repo", "/repo/deploy/prod#host", "root@host")
	if err == nil || !strings.Contains(err.Error(), "probe disk labels") {
		t.Fatalf("expected probe failure, got %v", err)
	}
	if len(f.nixCalls) != 0 {
		t.Fatalf("expected zero nixRun calls when probe fails, got %v", f.nixCalls)
	}
}

func TestOriginReadyRejectsAForbiddenEnter(t *testing.T) {
	enter := deployProbes("loft.example.com")[1]
	if enter.url != "https://ws.loft.example.com/_loftbox/enter" {
		t.Fatalf("probe %q is not the workspace origin's enter route", enter.url)
	}
	for _, status := range []int{http.StatusForbidden, http.StatusNotFound, http.StatusBadGateway} {
		if originReady(enter.want, status) {
			t.Fatalf("originReady(%d) = true, want false: the portal answers 302 on /_loftbox/enter, so a 403 from forward_auth or Caddy is not that route working", status)
		}
	}
	if !originReady(enter.want, http.StatusFound) {
		t.Fatal("originReady(302) = false: the portal's enter handler redirects with 302")
	}
}

func TestOriginReadyRequiresHealthz(t *testing.T) {
	health := deployProbes("loft.example.com")[0]
	if health.url != "https://loft.example.com/healthz" {
		t.Fatalf("probe %q is not the portal's health route", health.url)
	}
	if !originReady(health.want, http.StatusOK) {
		t.Fatal("healthz 200 must pass")
	}
	for _, status := range []int{http.StatusNoContent, http.StatusFound, http.StatusForbidden, http.StatusNotFound} {
		if originReady(health.want, status) {
			t.Fatalf("originReady(%d) = true, want false: only the portal's 200 proves it is up", status)
		}
	}
}
