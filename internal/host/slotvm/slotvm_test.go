package slotvm_test

import (
	"strings"
	"testing"

	"loftbox/internal/host/slotvm"
	"loftbox/internal/shared/addr"
)

func TestArgsCarryEverythingSlotSpecific(t *testing.T) {
	args, err := slotvm.Args(addr.Slot(3), "/var/lib/loftbox/slots")
	if err != nil {
		t.Fatal(err)
	}
	line := strings.Join(args, " ")
	for _, want := range []string{
		"file=/var/lib/loftbox/slots/3/state.img",
		"virtio-blk-device,drive=loftstate,serial=loft-state",
		"path=/var/lib/loftbox/slots/3/config",
		"readonly=on",
		"virtio-9p-device,fsdev=loftconfig,mount_tag=loft-config",
		"restrict=on,hostfwd=tcp:127.0.0.1:13083-10.0.2.15:3080",
		"virtio-net-device,netdev=slirp,mac=02:00:00:00:00:01",
		"ifname=loft-s3,",
		"virtio-net-device,netdev=loft,mac=02:4c:46:00:00:03",
	} {
		if !strings.Contains(line, want) {
			t.Errorf("args missing %q:\n%s", want, line)
		}
	}
	for _, banned := range []string{"-pci", "romfile="} {
		if strings.Contains(line, banned) {
			t.Errorf("args unexpectedly contained %q:\n%s", banned, line)
		}
	}
	for _, a := range args {
		if strings.ContainsAny(a, " \t\n") {
			t.Errorf("argument %q would be split by the runner", a)
		}
	}
}

func TestArgsRefuseBadInput(t *testing.T) {
	if _, err := slotvm.Args(addr.Slot(254), "/var/lib/loftbox/slots"); err == nil {
		t.Error("slot 254 accepted")
	}
	if _, err := slotvm.Args(addr.Slot(1), "/var/lib/loft box/slots"); err == nil {
		t.Error("a path with a space accepted")
	}
	if _, err := slotvm.Args(addr.Slot(1), "/var/lib/a,b"); err == nil {
		t.Error("a path with a comma accepted")
	}
}
