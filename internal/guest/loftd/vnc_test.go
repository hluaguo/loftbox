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
