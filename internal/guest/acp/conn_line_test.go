package acp_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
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
		t.Cleanup(func() { _ = p.Close() })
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

func captureWarnings(t *testing.T) *logBuffer {
	t.Helper()
	logs := &logBuffer{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(logs, &slog.HandlerOptions{Level: slog.LevelWarn})))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return logs
}

func overLimitWarnings(t *testing.T, logs *logBuffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		if line == "" {
			continue
		}
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("log line %q is not json: %v", line, err)
		}
		if rec["msg"] == "acp message over limit" {
			out = append(out, rec)
		}
	}
	return out
}

func TestAgentLineOverTheLimitClosesTheConnection(t *testing.T) {
	logs := captureWarnings(t)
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

	pending := make(chan error, 1)
	go func() {
		var out json.RawMessage
		pending <- agent.conn.Call(t.Context(), "session/prompt", map[string]any{"sessionId": "s1"}, &out)
	}()
	request, err := bufio.NewReader(agent.peer).ReadString('\n')
	if err != nil {
		t.Fatalf("read the pending request: %v", err)
	}
	if !strings.Contains(request, "session/prompt") {
		t.Fatalf("the pending call did not reach the peer: %q", request)
	}

	line, _ := updateLine(t, lineBytes)
	var statsBefore, statsAfter runtime.MemStats
	runtime.ReadMemStats(&statsBefore)
	written := 0
	var writeErr error
	for written < len(line) {
		n, werr := agent.peer.Write(line[written:])
		written += n
		if werr != nil {
			writeErr = werr
			break
		}
	}
	runtime.ReadMemStats(&statsAfter)
	t.Logf("a %d byte line allocated %d bytes on the guest side and the peer wrote %d of %d bytes", lineBytes, statsAfter.TotalAlloc-statsBefore.TotalAlloc, written, len(line))
	if writeErr == nil {
		t.Fatalf("the peer wrote all %d bytes of a line over the %d byte limit", len(line), acp.MaxLineBytes)
	}
	if written >= lineBytes {
		t.Fatalf("the peer wrote %d bytes of a %d byte line, which the guest read", written, lineBytes)
	}

	var closeErr error
	select {
	case closeErr = <-closed:
	case got := <-notified:
		t.Fatalf("a %d byte line reached the notify callback with %d text bytes", lineBytes, got)
	}
	if closeErr == nil {
		t.Fatal("the connection closed without an error")
	}
	if !strings.Contains(closeErr.Error(), `agent "loft"`) {
		t.Fatalf("close error %q does not name the agent", closeErr)
	}
	if !strings.Contains(closeErr.Error(), strconv.Itoa(acp.MaxLineBytes)) {
		t.Fatalf("close error %q does not name the %d byte limit", closeErr, acp.MaxLineBytes)
	}
	select {
	case <-agent.conn.Done():
	default:
		t.Fatal("the connection is not done after a line over the limit")
	}
	select {
	case got := <-notified:
		t.Fatalf("a line over the limit still reached the notify callback with %d text bytes", got)
	default:
	}
	select {
	case err := <-pending:
		if err == nil || !strings.Contains(err.Error(), "message too large") {
			t.Fatalf("the pending call returned %v, not the line-limit error", err)
		}
	case <-t.Context().Done():
		t.Fatal("the pending call hung after a line over the limit")
	}

	warns := overLimitWarnings(t, logs)
	if len(warns) != 1 {
		t.Fatalf("a line over the limit logged %d warnings, want one; logged:\n%s", len(warns), logs.String())
	}
	if warns[0]["agent"] != "loft" {
		t.Fatalf("the warning names agent %v, want loft", warns[0]["agent"])
	}
	if warns[0]["limit"] != float64(acp.MaxLineBytes) {
		t.Fatalf("the warning carries limit %v, want %d", warns[0]["limit"], acp.MaxLineBytes)
	}
}

func TestAgentLinesUpToTheLimitAreDelivered(t *testing.T) {
	for _, lineBytes := range []int{8 << 20, 15 << 20, acp.MaxLineBytes} {
		t.Run(fmt.Sprintf("%d bytes", lineBytes), func(t *testing.T) {
			logs := captureWarnings(t)
			notified := make(chan int, 1)
			closed := make(chan error, 1)
			agent := dialLineAgent(t, func(c *acp.Conn, method string, params json.RawMessage) {
				var p struct {
					Content struct {
						Text string `json:"text"`
					} `json:"content"`
				}
				if err := json.Unmarshal(params, &p); err != nil {
					notified <- -1
					return
				}
				notified <- len(p.Content.Text)
			}, func(c *acp.Conn, err error) {
				closed <- err
			})

			line, text := updateLine(t, lineBytes)
			if _, err := agent.peer.Write(line); err != nil {
				t.Fatalf("write %d byte line: %v", len(line), err)
			}
			select {
			case got := <-notified:
				if got != text {
					t.Fatalf("delivered %d text bytes of a %d byte line, want %d", got, lineBytes, text)
				}
			case err := <-closed:
				t.Fatalf("the connection closed with %v on a %d byte line", err, lineBytes)
			}
			if warns := overLimitWarnings(t, logs); len(warns) != 0 {
				t.Fatalf("a %d byte line logged %d limit warnings; logged:\n%s", lineBytes, len(warns), logs.String())
			}
			select {
			case err := <-closed:
				t.Fatalf("the connection closed with %v after a %d byte line", err, lineBytes)
			default:
			}
		})
	}
}
