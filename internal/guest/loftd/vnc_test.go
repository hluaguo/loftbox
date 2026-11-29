package loftd_test

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

func cutText(text []byte) []byte {
	msg := make([]byte, 8+len(text))
	msg[0] = 6
	binary.BigEndian.PutUint32(msg[4:], uint32(len(text)))
	copy(msg[8:], text)
	return msg
}

func TestDesktopForwardsTheViewersSharedFlag(t *testing.T) {
	e := newEnv(t)
	conn, done := desktopConn(t, e, "")
	defer done()
	rfb38Handshake(t, conn, 0)
	waitFor(t, "client init", func() bool { return e.vnc.sessions() == 1 })
	if e.vnc.shared[0] != 0 {
		t.Fatalf("client init %d, want the viewer's own shared flag 0", e.vnc.shared[0])
	}
}

func TestDesktopClipboardLargerThan32KiB(t *testing.T) {
	e := newEnv(t)
	conn, done := rfbClient(t, e, "?control=1")
	defer done()
	waitFor(t, "control held", e.control.Held)

	text := []byte(strings.Repeat("paste line\n", 8<<10))
	if _, err := conn.Write(cutText(text)); err != nil {
		t.Fatalf("write clipboard: %v", err)
	}
	if _, err := conn.Write(fbur()); err != nil {
		t.Fatalf("write after clipboard: %v", err)
	}
	waitFor(t, "update request after the clipboard", func() bool { return bytes.Contains(e.vnc.bytes(), fbur()) })
	if !bytes.Contains(e.vnc.bytes(), text) {
		t.Fatalf("the desktop never received %d bytes of clipboard", len(text))
	}
}
