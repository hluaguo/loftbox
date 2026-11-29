package loftd_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func rfb33Handshake(t *testing.T, conn net.Conn, shared byte) {
	t.Helper()
	r := bufio.NewReader(conn)
	version := make([]byte, 12)
	if _, err := io.ReadFull(r, version); err != nil {
		t.Fatalf("read the server version: %v", err)
	}
	if string(version) != rfb33 {
		t.Fatalf("the desktop advertised %q, want %q", version, rfb33)
	}
	if _, err := conn.Write(version); err != nil {
		t.Fatalf("write the client version: %v", err)
	}
	security := make([]byte, 4)
	if _, err := io.ReadFull(r, security); err != nil {
		t.Fatalf("read the security type: %v", err)
	}
	if got := binary.BigEndian.Uint32(security); got != 1 {
		t.Fatalf("the desktop offered security type %d, want None", got)
	}
	if _, err := conn.Write([]byte{shared}); err != nil {
		t.Fatalf("write client init: %v", err)
	}
	init := make([]byte, 24)
	if _, err := io.ReadFull(r, init); err != nil {
		t.Fatalf("read server init: %v", err)
	}
	name := make([]byte, binary.BigEndian.Uint32(init[20:24]))
	if _, err := io.ReadFull(r, name); err != nil {
		t.Fatalf("read the desktop name: %v", err)
	}
	if len(name) == 0 {
		t.Fatal("the desktop sent no name")
	}
}

func TestDesktopConnectsToAVersion33Server(t *testing.T) {
	vnc := newFakeVNCWith(t, rfb33, 1)
	e := newEnvWithVNC(t, placeholderUI, placeholderViewer, nil, vnc)
	conn, done := desktopConn(t, e, "")
	defer done()
	rfb33Handshake(t, conn, 1)
	if got := vnc.clientVersion(); got != rfb33 {
		t.Fatalf("the desktop saw client version %q, want %q", got, rfb33)
	}
	if _, err := conn.Write(append(append(key(1), pointer()...), fbur()...)); err != nil {
		t.Fatalf("write after the handshake: %v", err)
	}
	waitFor(t, "an update request over the 3.3 handshake", func() bool { return bytes.Contains(vnc.bytes(), fbur()) })
	if got := vnc.bytes(); bytes.Contains(got, key(1)) || bytes.Contains(got, pointer()) {
		t.Fatalf("a view-only viewer's input reached the 3.3 server: %v", got)
	}
	if e.control.Held() {
		t.Fatal("the view-only viewer took control")
	}
	if len(vnc.shared) != 1 || vnc.shared[0] != 1 {
		t.Fatalf("client init %v, want the viewer's own shared flag 1", vnc.shared)
	}
}

func TestDesktopRefusesA33ServerThatIsNotNone(t *testing.T) {
	vnc := newFakeVNCWith(t, rfb33, 2)
	e := newEnvWithVNC(t, placeholderUI, placeholderViewer, nil, vnc)
	conn := dialDesktop(t, e, "")
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	_, version, err := conn.Read(ctx)
	if err != nil || string(version) != rfb33 {
		t.Fatalf("version %q %v", version, err)
	}
	if err := conn.Write(ctx, websocket.MessageBinary, version); err != nil {
		t.Fatalf("write the client version: %v", err)
	}
	_, security, err := conn.Read(ctx)
	if err != nil || binary.BigEndian.Uint32(security) != 2 {
		t.Fatalf("security type %v %v", security, err)
	}
	_, _, err = conn.Read(ctx)
	var closed websocket.CloseError
	if !errors.As(err, &closed) || closed.Code != websocket.StatusPolicyViolation {
		t.Fatalf("a VNC-auth-only 3.3 server did not close with %d: %v", websocket.StatusPolicyViolation, err)
	}
}
