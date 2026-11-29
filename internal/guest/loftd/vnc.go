package loftd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/shared/clock"
)

var errUnknownMessage = errors.New("unknown RFB client message")

const rfbSecurityNone = 1

func readRefusal(r *bufio.Reader) error {
	raw := make([]byte, 4)
	if _, err := io.ReadFull(r, raw); err != nil {
		return fmt.Errorf("refusal reason: %w", err)
	}
	n := binary.BigEndian.Uint32(raw)
	if n > 512 {
		return fmt.Errorf("desktop refused the connection (%d-byte reason)", n)
	}
	text := make([]byte, n)
	if _, err := io.ReadFull(r, text); err != nil {
		return fmt.Errorf("refusal reason: %w", err)
	}
	if n == 0 {
		return errors.New("desktop refused the connection")
	}
	return fmt.Errorf("desktop refused the connection: %s", strings.ToValidUTF8(string(text), "?"))
}

type rfbVersion int

const (
	version33 rfbVersion = 3003
	version37 rfbVersion = 3007
	version38 rfbVersion = 3008
)

func parseRFBVersion(raw []byte) (rfbVersion, error) {
	if len(raw) != 12 || !bytes.HasPrefix(raw, []byte("RFB ")) || raw[11] != '\n' {
		return 0, fmt.Errorf("unreadable version %q", raw)
	}
	major, err := strconv.Atoi(string(raw[4:7]))
	if err != nil {
		return 0, fmt.Errorf("unreadable version %q: %w", raw, err)
	}
	minor, err := strconv.Atoi(string(raw[8:11]))
	if err != nil {
		return 0, fmt.Errorf("unreadable version %q: %w", raw, err)
	}
	version := rfbVersion(major*1000 + minor)
	switch version {
	case version33, version37, version38:
		return version, nil
	}
	return 0, fmt.Errorf("unsupported version %q", raw)
}

func (v rfbVersion) String() string {
	return fmt.Sprintf("RFB %03d.%03d\n", int(v)/1000, int(v)%1000)
}

func (v rfbVersion) listsSecurityTypes() bool { return v >= version37 }

func (v rfbVersion) reportsSecurityResult() bool { return v >= version38 }

type rfbFilter struct {
	control bool
	onInput func()
}

func (f rfbFilter) handshake(client *bufio.Reader, clientOut io.Writer, server *bufio.Reader, serverOut io.Writer) error {
	raw := make([]byte, 12)
	if _, err := io.ReadFull(server, raw); err != nil {
		return fmt.Errorf("server version: %w", err)
	}
	serverVersion, err := parseRFBVersion(raw)
	if err != nil {
		return fmt.Errorf("server version: %w", err)
	}
	if _, err := clientOut.Write(raw); err != nil {
		return err
	}
	if _, err := io.ReadFull(client, raw); err != nil {
		return fmt.Errorf("client version: %w", err)
	}
	clientVersion, err := parseRFBVersion(raw)
	if err != nil {
		return fmt.Errorf("client version: %w", err)
	}
	version := clientVersion
	if serverVersion < clientVersion {
		version = serverVersion
	}
	if _, err := serverOut.Write([]byte(version.String())); err != nil {
		return err
	}
	if version.listsSecurityTypes() {
		return handshakeSecurityTypes(client, clientOut, server, serverOut, version)
	}
	return handshakeSecurityType(client, clientOut, server, serverOut)
}

func handshakeSecurityTypes(client *bufio.Reader, clientOut io.Writer, server *bufio.Reader, serverOut io.Writer, version rfbVersion) error {
	n, err := server.ReadByte()
	if err != nil {
		return fmt.Errorf("security types: %w", err)
	}
	types := make([]byte, n)
	if _, err := io.ReadFull(server, types); err != nil {
		return fmt.Errorf("security types: %w", err)
	}
	if _, err := clientOut.Write(append([]byte{n}, types...)); err != nil {
		return err
	}
	if n == 0 {
		return readRefusal(server)
	}
	choice, err := client.ReadByte()
	if err != nil {
		return fmt.Errorf("security choice: %w", err)
	}
	if choice != rfbSecurityNone {
		return fmt.Errorf("security type %d: only None runs over the guest socket", choice)
	}
	if _, err := serverOut.Write([]byte{choice}); err != nil {
		return err
	}
	if version.reportsSecurityResult() {
		result := make([]byte, 4)
		if _, err := io.ReadFull(server, result); err != nil {
			return fmt.Errorf("security result: %w", err)
		}
		if _, err := clientOut.Write(result); err != nil {
			return err
		}
	}
	return forwardClientInit(client, serverOut)
}

func handshakeSecurityType(client *bufio.Reader, clientOut io.Writer, server *bufio.Reader, serverOut io.Writer) error {
	raw := make([]byte, 4)
	if _, err := io.ReadFull(server, raw); err != nil {
		return fmt.Errorf("security type: %w", err)
	}
	if _, err := clientOut.Write(raw); err != nil {
		return err
	}
	if typ := binary.BigEndian.Uint32(raw); typ == 0 {
		return readRefusal(server)
	} else if typ != rfbSecurityNone {
		return fmt.Errorf("security type %d: only None runs over the guest socket", typ)
	}
	return forwardClientInit(client, serverOut)
}

func forwardClientInit(client *bufio.Reader, serverOut io.Writer) error {
	shared, err := client.ReadByte()
	if err != nil {
		return fmt.Errorf("client init: %w", err)
	}
	_, err = serverOut.Write([]byte{shared})
	return err
}

func (f rfbFilter) messages(client *bufio.Reader, server io.Writer) error {
	for {
		typ, err := client.ReadByte()
		if err != nil {
			return err
		}
		msg, input, err := readMessage(typ, client)
		if err != nil {
			return err
		}
		if input && !f.control {
			continue
		}
		if input {
			f.onInput()
		}
		if _, err := server.Write(msg); err != nil {
			return err
		}
	}
}

func readN(r *bufio.Reader, head []byte, n int) ([]byte, error) {
	buf := make([]byte, len(head)+n)
	copy(buf, head)
	if _, err := io.ReadFull(r, buf[len(head):]); err != nil {
		return nil, err
	}
	return buf, nil
}

func readMessage(typ byte, r *bufio.Reader) ([]byte, bool, error) {
	head := []byte{typ}
	switch typ {
	case 0:
		msg, err := readN(r, head, 19)
		return msg, false, err
	case 2:
		hdr, err := readN(r, head, 3)
		if err != nil {
			return nil, false, err
		}
		msg, err := readN(r, hdr, 4*int(binary.BigEndian.Uint16(hdr[2:4])))
		return msg, false, err
	case 3:
		msg, err := readN(r, head, 9)
		return msg, false, err
	case 4:
		msg, err := readN(r, head, 7)
		return msg, true, err
	case 5:
		msg, err := readN(r, head, 5)
		return msg, true, err
	case 6:
		hdr, err := readN(r, head, 7)
		if err != nil {
			return nil, true, err
		}
		n := int32(binary.BigEndian.Uint32(hdr[4:8]))
		if n < 0 {
			n = -n
		}
		if n > 16<<20 {
			return nil, true, errors.New("clipboard message too large")
		}
		msg, err := readN(r, hdr, int(n))
		return msg, true, err
	case 150:
		msg, err := readN(r, head, 9)
		return msg, false, err
	case 248:
		hdr, err := readN(r, head, 8)
		if err != nil {
			return nil, false, err
		}
		n := int(hdr[8])
		if n > 64 {
			return nil, false, errors.New("fence payload too large")
		}
		msg, err := readN(r, hdr, n)
		return msg, false, err
	case 251:
		hdr, err := readN(r, head, 7)
		if err != nil {
			return nil, false, err
		}
		msg, err := readN(r, hdr, 16*int(hdr[6]))
		return msg, true, err
	case 255:
		sub, err := r.ReadByte()
		if err != nil {
			return nil, false, err
		}
		if sub != 0 {
			return nil, false, fmt.Errorf("%w: QEMU subtype %d", errUnknownMessage, sub)
		}
		msg, err := readN(r, []byte{typ, sub}, 10)
		return msg, true, err
	}
	return nil, false, fmt.Errorf("%w: type %d", errUnknownMessage, typ)
}

type Desktop struct {
	Socket  string
	Control *Control
	Clock   clock.Clock

	mu     sync.Mutex
	viewer *websocket.Conn
	done   chan struct{}
}

const (
	controlKeepalive = 20 * time.Second
	controlPongWait  = 10 * time.Second
)

func (d *Desktop) Running(ctx context.Context) bool {
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "unix", d.Socket)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

func (d *Desktop) ServeWS(w http.ResponseWriter, r *http.Request) {
	control := r.URL.Query().Get("control") == "1"
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"binary"}})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if control {
		release, taken := d.Control.Take()
		if !taken {
			ws.Close(websocket.StatusTryAgainLater, "someone else is controlling this desktop")
			return
		}
		defer release()
		go d.watch(ctx, cancel, ws)
	}
	if !d.takeOver(ctx, ws) {
		ws.Close(websocket.StatusTryAgainLater, "the previous viewer is still closing")
		return
	}
	var dialer net.Dialer
	vnc, err := dialer.DialContext(ctx, "unix", d.Socket)
	if err != nil {
		ws.Close(websocket.StatusTryAgainLater, "desktop not running")
		return
	}
	defer vnc.Close()
	browser := websocket.NetConn(ctx, ws, websocket.MessageBinary)
	defer browser.Close()
	f := rfbFilter{control: control, onInput: func() { d.Control.Input(d.Clock.Now()) }}
	clientR := bufio.NewReader(browser)
	serverR := bufio.NewReader(vnc)
	if err := f.handshake(clientR, browser, serverR, vnc); err != nil {
		ws.Close(websocket.StatusPolicyViolation, reason(err))
		return
	}
	go func() {
		_, _ = io.Copy(browser, serverR)
		cancel()
	}()
	_ = f.messages(clientR, vnc)
}

func (d *Desktop) takeOver(ctx context.Context, ws *websocket.Conn) bool {
	done := make(chan struct{})
	d.mu.Lock()
	previous, previousDone := d.viewer, d.done
	d.viewer, d.done = ws, done
	d.mu.Unlock()
	go func() {
		<-ctx.Done()
		d.mu.Lock()
		if d.viewer == ws {
			d.viewer, d.done = nil, nil
		}
		d.mu.Unlock()
		close(done)
	}()
	if previous == nil {
		return true
	}
	_ = previous.Close(websocket.StatusGoingAway, "replaced by a newer viewer")
	select {
	case <-previousDone:
		return true
	case <-ctx.Done():
		return false
	}
}

func reason(err error) string {
	const limit = 100
	text := "handshake refused: " + err.Error()
	if len(text) > limit {
		text = text[:limit]
	}
	return strings.ToValidUTF8(text, "?")
}

func (d *Desktop) watch(ctx context.Context, cancel context.CancelFunc, ws *websocket.Conn) {
	for {
		if err := clock.Wait(ctx, d.Clock, controlKeepalive); err != nil {
			return
		}
		pinged := make(chan error, 1)
		go func() { pinged <- ws.Ping(ctx) }()
		select {
		case <-ctx.Done():
			return
		case err := <-pinged:
			if err != nil {
				cancel()
				return
			}
		case <-d.Clock.After(controlPongWait):
			cancel()
			return
		}
	}
}
