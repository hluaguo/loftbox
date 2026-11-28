package acp_test

import (
	"bytes"
	"encoding/json"
	"net"
	"path/filepath"
	"runtime"
	"testing"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/addr"
)

type lineAgent struct {
	conn *acp.Conn
	peer net.Conn
}

func dialLineAgent(t *testing.T, onNotify acp.NotifyFunc, onClose acp.CloseFunc) *lineAgent {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "loft.sock")
	ln, err := addr.ListenUnix(t.Context(), sock)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	peers := make(chan net.Conn, 1)
	go func() {
		c, aerr := ln.Accept()
		if aerr == nil {
			peers <- c
		}
	}()
	conn, err := acp.DialUnix(t.Context(), t.Context(), sock, onNotify, nil, onClose)
	if err != nil {
		t.Fatalf("dial %s: %v", sock, err)
	}
	t.Cleanup(func() {
		_ = conn.Close()
		select {
		case p := <-peers:
			_ = p.Close()
		default:
		}
	})
	select {
	case p := <-peers:
		return &lineAgent{conn: conn, peer: p}
	case <-conn.Done():
		t.Fatal("connection closed before the peer was accepted")
		return nil
	}
}

func updateLine(t *testing.T, lineBytes int) ([]byte, int) {
	t.Helper()
	head := `{"jsonrpc":"2.0","method":"session/update","params":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"`
	tail := `"}}}`
	text := lineBytes - len(head) - len(tail)
	if text < 1 {
		t.Fatalf("a %d byte line leaves no room for text", lineBytes)
	}
	line := make([]byte, 0, lineBytes+1)
	line = append(line, head...)
	line = append(line, bytes.Repeat([]byte("x"), text)...)
	line = append(line, tail...)
	return append(line, '\n'), text
}

func TestAgentUpdateOverTheLineLimitIsBufferedWhole(t *testing.T) {
	const lineBytes = 20 << 20
	notified := make(chan int, 1)
	closed := make(chan error, 1)
	agent := dialLineAgent(t, func(c *acp.Conn, method string, params json.RawMessage) {
		var p struct {
			Content struct {
				Text string `json:"text"`
			} `json:"content"`
		}
		_ = json.Unmarshal(params, &p)
		notified <- len(p.Content.Text)
	}, func(c *acp.Conn, err error) {
		closed <- err
	})

	line, text := updateLine(t, lineBytes)
	var statsBefore, statsAfter runtime.MemStats
	runtime.ReadMemStats(&statsBefore)
	if _, err := agent.peer.Write(line); err != nil {
		t.Fatalf("write %d byte line: %v", len(line), err)
	}
	select {
	case got := <-notified:
		runtime.ReadMemStats(&statsAfter)
		t.Logf("a %d byte line allocated %d bytes on the guest side", lineBytes, statsAfter.TotalAlloc-statsBefore.TotalAlloc)
		if got != text {
			t.Fatalf("delivered %d text bytes of a %d byte line, want %d", got, lineBytes, text)
		}
	case err := <-closed:
		t.Fatalf("the connection closed with %v before a %d byte line reached the notify callback", err, lineBytes)
	}
}
