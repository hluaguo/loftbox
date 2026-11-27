package main

import (
	"context"
	"errors"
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
