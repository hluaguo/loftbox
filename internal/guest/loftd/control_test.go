package loftd_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/shared/httpx"
)

func dialDesktop(t *testing.T, e *env, query string) *websocket.Conn {
	t.Helper()
	hdr := http.Header{"X-Loftbox-Tenant": {string(alice)}, "X-Loftbox-Key": {e.key}}
	conn, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(e.srv.URL, "http")+"/desktop/ws"+query, &websocket.DialOptions{
		HTTPClient:   httpx.Client(5 * time.Second),
		HTTPHeader:   hdr,
		Subprotocols: []string{"binary"},
	})
	if err != nil {
		t.Fatalf("dial desktop: %v", err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	return conn
}

func readClose(t *testing.T, conn *websocket.Conn) websocket.CloseError {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	_, _, err := conn.Read(ctx)
	var closed websocket.CloseError
	if !errors.As(err, &closed) {
		t.Fatalf("expected a close frame, got %v", err)
	}
	return closed
}

func desktopControl(t *testing.T, e *env) bool {
	t.Helper()
	resp, body := e.req(t, http.MethodGet, "/status", "", true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/status: %d %s", resp.StatusCode, body)
	}
	var status struct {
		Desktop struct {
			Control bool `json:"control"`
		} `json:"desktop"`
	}
	if err := json.Unmarshal([]byte(body), &status); err != nil {
		t.Fatalf("/status: %v (%s)", err, body)
	}
	return status.Desktop.Control
}

func TestDesktopControlIsExclusive(t *testing.T) {
	e := newEnv(t)
	_, closeFirst := rfbClient(t, e, "?control=1")
	defer closeFirst()
	waitFor(t, "the first controller to hold the lock", e.control.Held)
	if !desktopControl(t, e) {
		t.Fatal("/status reports no controller while one is connected")
	}

	second := dialDesktop(t, e, "?control=1")
	closed := readClose(t, second)
	if closed.Code != websocket.StatusTryAgainLater {
		t.Fatalf("the second controller closed with %d %q, want %d", closed.Code, closed.Reason, websocket.StatusTryAgainLater)
	}
	if !strings.Contains(strings.ToLower(closed.Reason), "control") {
		t.Fatalf("the close reason %q does not tell the viewer why it was refused", closed.Reason)
	}
	if n := e.vnc.sessions(); n != 1 {
		t.Fatalf("the refused controller opened %d desktop sessions, want 1", n)
	}
	if !e.control.Held() {
		t.Fatal("the refused controller took the lock")
	}
	if !desktopControl(t, e) {
		t.Fatal("/status lost the lock while the first controller is connected")
	}

	closeFirst()
	waitFor(t, "the lock to be released when the first controller closes", func() bool { return !e.control.Held() })
	if desktopControl(t, e) {
		t.Fatal("/status still reports a controller after the first one closed")
	}

	third, closeThird := rfbClient(t, e, "?control=1")
	defer closeThird()
	waitFor(t, "the third controller to hold the lock", e.control.Held)
	if !desktopControl(t, e) {
		t.Fatal("/status reports no controller while the third is connected")
	}
	if _, err := third.Write(append(key(1), pointer()...)); err != nil {
		t.Fatalf("the third controller's input: %v", err)
	}
	waitFor(t, "the third controller's input to reach the desktop", func() bool { return bytes.Contains(e.vnc.bytes(), pointer()) })
}

func TestDesktopNewViewerReplacesTheOlder(t *testing.T) {
	e := newEnv(t)
	controller, closeController := rfbClient(t, e, "?control=1")
	defer closeController()
	waitFor(t, "control held", e.control.Held)

	viewer, closeViewer := rfbClient(t, e, "")
	defer closeViewer()
	waitFor(t, "the lock to be released when the controller's socket is replaced", func() bool { return !e.control.Held() })
	if desktopControl(t, e) {
		t.Fatal("/status still reports a controller after its socket was replaced")
	}
	controller.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := controller.Read(make([]byte, 1)); err == nil {
		t.Fatal("the replaced controller's socket stayed open")
	}

	if _, err := viewer.Write(append(key(1), pointer()...)); err != nil {
		t.Fatalf("read-only input: %v", err)
	}
	if _, err := viewer.Write(fbur()); err != nil {
		t.Fatalf("viewer update request: %v", err)
	}
	waitFor(t, "the viewer's update request", func() bool { return bytes.Contains(e.vnc.bytes(), fbur()) })
	if bytes.Contains(e.vnc.bytes(), pointer()) {
		t.Fatalf("the read-only viewer's input reached the desktop: %v", e.vnc.bytes())
	}
	if e.control.Held() {
		t.Fatal("the read-only viewer took the lock")
	}
}

func TestDesktopControlIsRevokedWhenTheControllerGoesSilent(t *testing.T) {
	e, fake := newEnvWithClock(t)
	stale, closeStale := rfbClient(t, e, "?control=1")
	defer closeStale()
	waitFor(t, "control held", e.control.Held)

	waitFor(t, "the silent controller's lock to be revoked", func() bool {
		fake.Advance(5 * time.Second)
		return !e.control.Held()
	})
	if desktopControl(t, e) {
		t.Fatal("/status still reports a controller whose socket stopped answering")
	}
	stale.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := stale.Read(make([]byte, 1)); err == nil {
		t.Fatal("the silent controller's socket stayed open after the lock was revoked")
	}

	_, closeNext := rfbClient(t, e, "?control=1")
	defer closeNext()
	waitFor(t, "a new controller after the stale lock was revoked", e.control.Held)
}
