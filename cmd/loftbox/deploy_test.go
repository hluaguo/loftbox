package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type fakeDeployRunner struct {
	remoteFn func(command []string) ([]byte, error)
	nixCalls [][]string
	steps    []string
	stdins   map[string]string
}

func (f *fakeDeployRunner) remote(_ context.Context, _ string, stdin []byte, command ...string) ([]byte, error) {
	if stdin != nil {
		if f.stdins == nil {
			f.stdins = map[string]string{}
		}
		f.stdins[strings.Join(command, " ")] = string(stdin)
		return nil, nil
	}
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
	if err := deployHost(t.Context(), f, "/work/.loftbox/prod", "root@host", "", map[string]string{"provider-anthropic": "sk-test"}); err != nil {
		t.Fatal(err)
	}
	if len(f.nixCalls) != 1 || f.nixCalls[0][3] != "nixpkgs#nixos-rebuild" || !slices.Contains(f.nixCalls[0], "path:/work/.loftbox/prod#host") {
		t.Fatalf("expected nixos-rebuild switch, got %v", f.nixCalls)
	}
	if len(f.stdins) != 1 {
		t.Fatalf("secrets were not uploaded once each: %v", f.stdins)
	}
	for cmd, value := range f.stdins {
		if !strings.Contains(cmd, "/etc/loftbox/secrets/provider-anthropic") || strings.Contains(cmd, "sk-test") || value != "sk-test" {
			t.Fatalf("secret upload %q carried %q; the value belongs on stdin only", cmd, value)
		}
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
	if err := deployHost(t.Context(), f, "/work/.loftbox/prod", "root@host", "", nil); err != nil {
		t.Fatal(err)
	}
	if len(f.nixCalls) != 1 || f.nixCalls[0][1] != nixosAnywhere || !slices.Contains(f.nixCalls[0], "--extra-files") {
		t.Fatalf("expected nixos-anywhere call with the staged secrets, got %v", f.nixCalls)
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
	err := deployHost(t.Context(), f, "/work/.loftbox/prod", "root@host", "", nil)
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
	err := deployHost(t.Context(), f, "/work/.loftbox/prod", "root@host", "", nil)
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

func TestRunDeployRefusesForceWithoutReason(t *testing.T) {
	e := &env{root: "", stdout: io.Discard, stderr: io.Discard}
	err := runDeploy(t.Context(), e, []string{"-force"})
	if err == nil || !strings.Contains(err.Error(), "-reason") {
		t.Fatalf("runDeploy(-force) = %v, want a refusal naming -reason before the deployment is read", err)
	}
}

func TestPlanDeployRefusesForceWithoutReason(t *testing.T) {
	for _, args := range [][]string{{"-force"}, {"-force", "-reason", "  "}} {
		plan, err := planDeploy(args)
		if err == nil {
			t.Fatalf("planDeploy(%v) = %+v, want a refusal", args, plan)
		}
		for _, want := range []string{"-reason", dataDiskLabel, "Nothing was done"} {
			if !strings.Contains(err.Error(), want) {
				t.Fatalf("planDeploy(%v) = %v, want it to mention %q", args, err, want)
			}
		}
	}
}

func TestPlanDeployRejectsReasonWithoutForce(t *testing.T) {
	if _, err := planDeploy([]string{"-reason", "because"}); err == nil || !strings.Contains(err.Error(), "-force") {
		t.Fatalf("planDeploy(-reason) = %v, want a refusal naming -force", err)
	}
}

func TestPlanDeployCarriesTheReason(t *testing.T) {
	plan, err := planDeploy([]string{"-f", "site.yaml", "-force", "-reason", "half-finished first install, no tenant data"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.file != "site.yaml" || plan.reason != "half-finished first install, no tenant data" {
		t.Fatalf("planDeploy = %+v", plan)
	}
}

func TestDeployHostForcePrintsTheReasonAndInstalls(t *testing.T) {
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
	if err := deployHost(t.Context(), f, "/work/.loftbox/prod", "root@host", "half-finished first install", nil); err != nil {
		t.Fatal(err)
	}
	if len(f.nixCalls) != 1 || f.nixCalls[0][1] != nixosAnywhere {
		t.Fatalf("expected one nixos-anywhere call, got %v", f.nixCalls)
	}
	if !strings.Contains(strings.Join(f.steps, "\n"), "half-finished first install") {
		t.Fatalf("the forced install never printed its reason: %v", f.steps)
	}
}
