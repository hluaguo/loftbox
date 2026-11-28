package slotvm_test

import (
	"os"
	"path/filepath"
	"testing"

	"loftbox/internal/host/slotvm"
)

func meminfo(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "meminfo")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestProcMeminfoReadsAvailable(t *testing.T) {
	path := meminfo(t, "MemTotal:       65856236 kB\nMemFree:         1036084 kB\nMemAvailable:    7854320 kB\nBuffers:          120344 kB\n")
	got, err := slotvm.ProcMeminfo{Path: path}.AvailableMiB()
	if err != nil {
		t.Fatalf("AvailableMiB: %v", err)
	}
	if got != 7670 {
		t.Fatalf("AvailableMiB = %d, want 7670 (7854320 kB / 1024)", got)
	}
}

func TestProcMeminfoRejectsAMissingLine(t *testing.T) {
	path := meminfo(t, "MemTotal: 65856236 kB\nMemFree: 1036084 kB\n")
	if _, err := (slotvm.ProcMeminfo{Path: path}).AvailableMiB(); err == nil {
		t.Fatal("a meminfo without MemAvailable must be an error, not an assumed value")
	}
}

func TestProcMeminfoRejectsAMissingFile(t *testing.T) {
	if _, err := (slotvm.ProcMeminfo{Path: filepath.Join(t.TempDir(), "absent")}).AvailableMiB(); err == nil {
		t.Fatal("a missing meminfo must be an error")
	}
}
