package portal_test

import (
	"errors"
	"strings"
	"testing"

	"loftbox/internal/host/portal"
)

var errNoMemory = errors.New("meminfo unreadable")

func TestWakeIsRefusedWhenMemoryIsShort(t *testing.T) {
	e := newEnv(t, 1)
	e.withMemory(fakeMemory{available: 512})
	b := e.browser()
	b.enterWorkspace("alice")
	if resp, body := b.post("/api/wake"); resp.StatusCode != 202 {
		t.Fatalf("wake: %d %s", resp.StatusCode, body)
	}
	v := e.vmState(b)
	if v.State != portal.Queued {
		t.Fatalf("state %+v, want queued: 512 MiB free cannot hold a 6144 MiB guest plus 256 MiB of overhead", v)
	}
	if started := e.units.started(); len(started) != 0 {
		t.Fatalf("started %v with 512 MiB free; the host OOM killer would pick the guest", started)
	}
	if !strings.Contains(v.Reason, "memory") || !strings.Contains(v.Reason, "512") || !strings.Contains(v.Reason, "6400") {
		t.Fatalf("reason %q must name the memory shortfall and both numbers", v.Reason)
	}
}

func TestWakeProceedsWhenMemoryIsEnough(t *testing.T) {
	e := newEnv(t, 1)
	e.withMemory(fakeMemory{available: 6400})
	b := e.browser()
	b.enterWorkspace("alice")
	b.post("/api/wake")
	if v := e.vmState(b); v.State != portal.Starting {
		t.Fatalf("state %+v, want starting: 6400 MiB free covers a 6400 MiB slot", v)
	}
	if started := e.units.started(); len(started) != 1 {
		t.Fatalf("started %v, want exactly one unit", started)
	}
}

func TestWakeProceedsWhenMemoryCannotBeRead(t *testing.T) {
	e := newEnv(t, 1)
	e.withMemory(fakeMemory{err: errNoMemory})
	b := e.browser()
	b.enterWorkspace("alice")
	b.post("/api/wake")
	if v := e.vmState(b); v.State != portal.Starting {
		t.Fatalf("state %+v: an unreadable meminfo must not stop every wake", v)
	}
}
