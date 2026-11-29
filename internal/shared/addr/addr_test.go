package addr_test

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/internal/shared/addr"
)

func TestSlotDerivation(t *testing.T) {
	s := addr.Slot(0)
	if s.TAPName() != "loft-s0" || s.HostIP().String() != "10.77.1.1" || s.GuestIP().String() != "10.77.1.2" {
		t.Fatalf("slot 0: %s %s %s", s.TAPName(), s.HostIP(), s.GuestIP())
	}
	if s.HostFwd().String() != "127.0.0.1:13080" || s.Unit() != "microvm@slot-0" {
		t.Fatalf("slot 0: %s %s", s.HostFwd(), s.Unit())
	}
	last := addr.Slot(addr.MaxSlots - 1)
	if err := last.Valid(); err != nil {
		t.Fatal(err)
	}
	if last.HostIP().String() != "10.77.254.1" {
		t.Fatalf("last slot host ip %s", last.HostIP())
	}
	if err := addr.CheckTAPName(last.TAPName()); err != nil {
		t.Fatal(err)
	}
	if addr.Slot(addr.MaxSlots).Valid() == nil || addr.Slot(-1).Valid() == nil {
		t.Fatal("out-of-range slot accepted")
	}
	if addr.Slot(1).MAC() == addr.Slot(2).MAC() {
		t.Fatal("slot MACs collide")
	}
}

func TestSlotForHostIP(t *testing.T) {
	for _, n := range []addr.Slot{0, 7, addr.MaxSlots - 1} {
		if got, ok := addr.SlotForHostIP(n.HostIP()); !ok || got != n {
			t.Fatalf("slot %d round trip: %d %v", n, got, ok)
		}
	}
	if _, ok := addr.SlotForHostIP(addr.Slot(3).GuestIP()); ok {
		t.Fatal("guest address mapped to a slot")
	}
}

func TestCheckTAPName(t *testing.T) {
	if addr.CheckTAPName(strings.Repeat("x", 16)) == nil {
		t.Fatal("16-character TAP name accepted")
	}
}

func TestParseOnlyAllowsInternalBinds(t *testing.T) {
	wild := net.JoinHostPort(net.IPv4zero.String(), "80")
	for _, bad := range []string{wild, net.JoinHostPort(net.IPv6unspecified.String(), "80"), "192.168.1.5:80", "10.77.1.2:80", "10.77.255.1:80", "10.77.1.1:0", "x"} {
		if _, err := addr.Parse(bad); err == nil {
			t.Errorf("Parse(%q) accepted", bad)
		}
	}
	for _, good := range []string{"127.0.0.1:8090", "[::1]:8090", "10.77.3.1:80", "10.0.2.15:3080"} {
		if _, err := addr.Parse(good); err != nil {
			t.Errorf("Parse(%q): %v", good, err)
		}
	}
}

func TestListenLoopback(t *testing.T) {
	ln, err := addr.Listen(t.Context(), addr.Loopback(0))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	if !strings.HasPrefix(ln.Addr().String(), "127.0.0.1:") {
		t.Fatalf("bound %s", ln.Addr())
	}
}

func TestSlotForMACAndName(t *testing.T) {
	for _, n := range []int{0, 1, 17, 253} {
		s := addr.Slot(n)
		if got, ok := addr.SlotForMAC(strings.ToUpper(s.MAC())); !ok || got != s {
			t.Errorf("SlotForMAC(%s) = %d %v", s.MAC(), got, ok)
		}
		if got, err := addr.SlotFromName(s.Name()); err != nil || got != s {
			t.Errorf("SlotFromName(%s) = %d %v", s.Name(), got, err)
		}
	}
	for _, mac := range []string{"02:00:00:00:00:01", "02:4c:46:00:00:fe", "02:4c:46:00:01:00", "02:4c:46:00:0x:01", "02:4c:46:00:0001"} {
		if s, ok := addr.SlotForMAC(mac); ok {
			t.Errorf("SlotForMAC(%s) accepted as %d", mac, s)
		}
	}
	for _, name := range []string{"slot-", "slot-01", "slot--1", "slot-254", "vm-3"} {
		if _, err := addr.SlotFromName(name); err == nil {
			t.Errorf("SlotFromName(%q) accepted", name)
		}
	}
}

func TestSocketExists(t *testing.T) {
	dir := t.TempDir()
	socket := filepath.Join(dir, "s")
	ln, err := addr.ListenUnix(t.Context(), socket)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	if !addr.SocketExists(socket) {
		t.Fatal("a bound unix socket is not reported")
	}
	if addr.SocketExists(filepath.Join(dir, "missing")) {
		t.Fatal("a missing path is reported as a socket")
	}
	file := filepath.Join(dir, "plain")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if addr.SocketExists(file) {
		t.Fatal("a regular file is reported as a socket")
	}
}
