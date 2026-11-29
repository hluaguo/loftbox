package loftd_test

import (
	"bufio"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/coder/websocket"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/shared/clock"
)

func zzHandshake38(t *testing.T, conn net.Conn) {
	t.Helper()
	r := bufio.NewReader(conn)
	v := make([]byte, 12)
	if _, err := io.ReadFull(r, v); err != nil {
		t.Fatalf("version: %v", err)
	}
	if _, err := conn.Write(v); err != nil {
		t.Fatalf("write version: %v", err)
	}
	n, err := r.ReadByte()
	if err != nil {
		t.Fatalf("types: %v", err)
	}
	if _, err := io.CopyN(io.Discard, r, int64(n)); err != nil {
		t.Fatalf("types body: %v", err)
	}
	if _, err := conn.Write([]byte{1}); err != nil {
		t.Fatalf("choice: %v", err)
	}
	res := make([]byte, 4)
	if _, err := io.ReadFull(r, res); err != nil {
		t.Fatalf("result: %v", err)
	}
	if binary.BigEndian.Uint32(res) != 0 {
		t.Fatalf("result %v", res)
	}
	if _, err := conn.Write([]byte{1}); err != nil {
		t.Fatalf("client init: %v", err)
	}
	init := make([]byte, 24)
	if _, err := io.ReadFull(r, init); err != nil {
		t.Fatalf("server init: %v", err)
	}
}

func zzDialDesktop(t *testing.T, url string) net.Conn {
	t.Helper()
	c, _, err := websocket.Dial(t.Context(), url, nil)
	if err != nil {
		t.Fatal(err)
	}
	return websocket.NetConn(t.Context(), c, websocket.MessageBinary)
}

func TestDebugRealXvncControlHandshake(t *testing.T) {
	d := &loftd.Desktop{Socket: "/tmp/xvnc-local.sock", Control: &loftd.Control{}, Clock: clock.Real{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /desktop/ws", d.ServeWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	url := "ws" + srv.URL[4:]

	ro := zzDialDesktop(t, url+"/desktop/ws")
	defer ro.Close()
	zzHandshake38(t, ro)
	t.Log("read-only handshake ok")

	ctl := zzDialDesktop(t, url+"/desktop/ws?control=1")
	defer ctl.Close()
	zzHandshake38(t, ctl)
	t.Log("control handshake ok")
}
