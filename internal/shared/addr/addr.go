package addr

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
)

const (
	PortalPort         = 8090
	GatewayControlPort = 3000
	InferencePort      = 80
	InferenceListen    = 3001
	EgressPort         = 3128
	StubProviderPort   = 3010
	HostFwdBase        = 13080
	LoftdPort          = 3080
	CuaPort            = 8000
	CuaGatePort        = 8001
	MaxSlots           = 254
	maxTAPName         = 15
)

var (
	loopback   = netip.MustParseAddr("127.0.0.1")
	GuestSlirp = netip.MustParseAddr("10.0.2.15")
	SlirpHost  = netip.MustParseAddr("10.0.2.2")
)

type Slot int

func (s Slot) Valid() error {
	if s < 0 || s >= MaxSlots {
		return fmt.Errorf("slot %d out of range [0,%d)", int(s), MaxSlots)
	}
	return nil
}

func (s Slot) TAPName() string { return "loft-s" + strconv.Itoa(int(s)) }

func (s Slot) HostIP() netip.Addr { return netip.AddrFrom4([4]byte{10, 77, byte(s + 1), 1}) }

func (s Slot) GuestIP() netip.Addr { return netip.AddrFrom4([4]byte{10, 77, byte(s + 1), 2}) }

func (s Slot) HostFwd() Bind { return Loopback(HostFwdBase + int(s)) }

func (s Slot) Unit() string { return "microvm@" + s.Name() }

func (s Slot) MAC() string { return fmt.Sprintf(slotMACPrefix+"%02x:%02x", int(s)>>8, int(s)&0xff) }

func SlotForHostIP(ip netip.Addr) (Slot, bool) {
	if !isTAPHost(ip.Unmap()) {
		return 0, false
	}
	return Slot(ip.Unmap().As4()[2] - 1), true
}

const slotMACPrefix = "02:4c:46:00:"

func SlotForMAC(mac string) (Slot, bool) {
	rest, ok := strings.CutPrefix(strings.ToLower(mac), slotMACPrefix)
	if !ok || len(rest) != 5 || rest[2] != ':' {
		return 0, false
	}
	hi, err1 := strconv.ParseUint(rest[:2], 16, 8)
	lo, err2 := strconv.ParseUint(rest[3:], 16, 8)
	s := Slot(hi<<8 | lo)
	if err1 != nil || err2 != nil || s.Valid() != nil {
		return 0, false
	}
	return s, true
}

func (s Slot) Name() string { return "slot-" + strconv.Itoa(int(s)) }

func SlotFromName(name string) (Slot, error) {
	rest, ok := strings.CutPrefix(name, "slot-")
	n, err := strconv.Atoi(rest)
	if !ok || err != nil || strconv.Itoa(n) != rest {
		return 0, fmt.Errorf("%q is not a slot name", name)
	}
	s := Slot(n)
	return s, s.Valid()
}

func CheckTAPName(name string) error {
	if len(name) > maxTAPName {
		return fmt.Errorf("TAP name %q is longer than %d characters", name, maxTAPName)
	}
	return nil
}

type Bind struct{ ap netip.AddrPort }

func Loopback(port int) Bind { return Bind{netip.AddrPortFrom(loopback, uint16(port))} }

func TAPHost(s Slot, port int) Bind { return Bind{netip.AddrPortFrom(s.HostIP(), uint16(port))} }

func Guest(port int) Bind { return Bind{netip.AddrPortFrom(GuestSlirp, uint16(port))} }

func Parse(s string) (Bind, error) {
	ap, err := netip.ParseAddrPort(s)
	if err != nil {
		return Bind{}, fmt.Errorf("listen address: %w", err)
	}
	b := Bind{ap}
	return b, b.check()
}

func (b Bind) String() string { return b.ap.String() }

func (b Bind) URL() string { return "http://" + b.ap.String() }

func (b Bind) Port() int { return int(b.ap.Port()) }

func (b Bind) check() error {
	ip := b.ap.Addr()
	switch {
	case !b.ap.IsValid():
		return errors.New("listen address needs an explicit IP and port")
	case ip.IsUnspecified():
		return fmt.Errorf("%s: wildcard listen addresses are banned", b)
	case ip.IsLoopback():
		return nil
	case b.ap.Port() == 0:
		return fmt.Errorf("%s: only loopback listeners may use an ephemeral port", b)
	case ip == GuestSlirp, isTAPHost(ip):
		return nil
	}
	return fmt.Errorf("%s: listeners bind loopback, a TAP host address or the guest SLiRP address", b)
}

func isTAPHost(ip netip.Addr) bool {
	if !ip.Is4() {
		return false
	}
	a := ip.As4()
	return a[0] == 10 && a[1] == 77 && a[2] >= 1 && int(a[2]) <= MaxSlots && a[3] == 1
}

func Listen(ctx context.Context, b Bind) (net.Listener, error) {
	if err := b.check(); err != nil {
		return nil, err
	}
	var lc net.ListenConfig
	if isTAPHost(b.ap.Addr()) {
		lc.Control = freebind
	}
	ln, err := lc.Listen(ctx, "tcp", b.String())
	if err != nil {
		return nil, fmt.Errorf("listen %s: %w", b, err)
	}
	return ln, nil
}

func SocketExists(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return info.Mode()&os.ModeSocket != 0
}

func ListenUnix(ctx context.Context, path string) (net.Listener, error) {
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "unix", path)
	if err != nil {
		return nil, fmt.Errorf("listen %s: %w", path, err)
	}
	return ln, nil
}
