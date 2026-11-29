package loftd_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func readUntilClose(t *testing.T, conn *websocket.Conn) websocket.CloseError {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	for {
		if _, _, err := conn.Read(ctx); err != nil {
			var closed websocket.CloseError
			if !errors.As(err, &closed) {
				t.Fatalf("expected a close frame, got %v", err)
			}
			return closed
		}
	}
}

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

func TestDesktopRefusalCarriesTheServerReason(t *testing.T) {
	for _, version := range []string{rfb33, rfb38} {
		t.Run(version, func(t *testing.T) {
			const reason = "Too many security failures"
			vnc := newFakeVNCWith(t, version, 1)
			vnc.refuse(reason)
			e := newEnvWithVNC(t, placeholderUI, placeholderViewer, nil, vnc)
			conn := dialDesktop(t, e, "?control=1")
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			_, advertised, err := conn.Read(ctx)
			if err != nil || string(advertised) != version {
				t.Fatalf("version %q %v", advertised, err)
			}
			if err := conn.Write(ctx, websocket.MessageBinary, []byte(rfb38)); err != nil {
				t.Fatalf("write the client version: %v", err)
			}
			closed := readUntilClose(t, conn)
			if closed.Code != websocket.StatusPolicyViolation {
				t.Fatalf("the refusal closed %d %q, want %d", closed.Code, closed.Reason, websocket.StatusPolicyViolation)
			}
			if !strings.Contains(closed.Reason, reason) {
				t.Fatalf("the close reason %q does not carry the desktop's %q", closed.Reason, reason)
			}
			waitFor(t, "the refused controller to release the lock", func() bool { return !e.control.Held() })
			if n := vnc.accepted(); n != 1 {
				t.Fatalf("the refused viewer made %d desktop connections, want 1", n)
			}
			if n := vnc.sessions(); n != 0 {
				t.Fatalf("a refused viewer opened %d desktop sessions, want 0", n)
			}
		})
	}
}

func TestStatusDoesNotOpenADesktopSession(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < 30; i++ {
		resp, body := e.req(t, http.MethodGet, "/status", "", true)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("/status: %d %s", resp.StatusCode, body)
		}
	}
	if n := e.vnc.accepted(); n != 0 {
		t.Fatalf("30 /status requests opened %d desktop connections, want 0", n)
	}
	_, closeViewer := rfbClient(t, e, "")
	defer closeViewer()
	waitFor(t, "the viewer to open one desktop connection", func() bool { return e.vnc.accepted() == 1 })
}
