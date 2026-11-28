package loftd

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/shared/clock"
)

var errUnknownMessage = errors.New("unknown RFB client message")

type rfbFilter struct {
	control bool
	onInput func()
}

func (f rfbFilter) handshake(client *bufio.Reader, clientOut io.Writer, server *bufio.Reader, serverOut io.Writer) error {
	version := make([]byte, 12)
	if _, err := io.ReadFull(server, version); err != nil {
		return fmt.Errorf("server version: %w", err)
	}
	if _, err := clientOut.Write(version); err != nil {
		return err
	}
	if _, err := io.ReadFull(client, version); err != nil {
		return fmt.Errorf("client version: %w", err)
	}
	if string(version) != "RFB 003.008\n" {
		return fmt.Errorf("unsupported client version %q", version)
	}
	if _, err := serverOut.Write(version); err != nil {
		return err
	}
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
		return errors.New("server refused the connection")
	}
	choice, err := client.ReadByte()
	if err != nil {
		return fmt.Errorf("security choice: %w", err)
	}
	if choice != 1 {
		return fmt.Errorf("security type %d: only None runs over the guest socket", choice)
	}
	if _, err := serverOut.Write([]byte{choice}); err != nil {
		return err
	}
	result := make([]byte, 4)
	if _, err := io.ReadFull(server, result); err != nil {
		return fmt.Errorf("security result: %w", err)
	}
	if _, err := clientOut.Write(result); err != nil {
		return err
	}
	if _, err := client.ReadByte(); err != nil {
		return fmt.Errorf("client init: %w", err)
	}
	_, err = serverOut.Write([]byte{1})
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
		ws.Close(websocket.StatusPolicyViolation, "handshake refused")
		return
	}
	go func() {
		_, _ = io.Copy(browser, serverR)
		cancel()
	}()
	_ = f.messages(clientR, vnc)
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
