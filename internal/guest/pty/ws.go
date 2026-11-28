package pty

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"loftbox/internal/shared/clock"
)

type Terminal struct {
	Socket  string
	Exec    *Exec
	OnInput func(time.Time)
	OnExit  func(code int, exited bool)
	Clock   clock.Clock
}

func (t *Terminal) input() {
	if t.OnInput == nil {
		return
	}
	c := t.Clock
	if c == nil {
		c = clock.Real{}
	}
	t.OnInput(c.Now())
}

func (t *Terminal) ServeWS(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	ws.SetReadLimit(1 << 20)
	defer ws.CloseNow()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	var dialer net.Dialer
	sock, err := dialer.DialContext(ctx, "unix", t.Socket)
	if err != nil {
		ws.Close(websocket.StatusTryAgainLater, "terminal unavailable")
		return
	}
	defer sock.Close()

	var sockMu sync.Mutex
	sendSock := func(kind byte, payload []byte) error {
		sockMu.Lock()
		defer sockMu.Unlock()
		return writeFrame(sock, kind, payload)
	}
	if t.Exec != nil {
		payload, err := json.Marshal(t.Exec)
		if err != nil || sendSock(frameExec, payload) != nil {
			ws.Close(websocket.StatusInternalError, "terminal unavailable")
			return
		}
	}

	exitCode, exited := 0, false
	readDone := make(chan struct{})
	defer func() {
		cancel()
		_ = sock.Close()
		<-readDone
		if t.OnExit != nil {
			t.OnExit(exitCode, exited)
		}
	}()
	go func() {
		defer close(readDone)
		defer cancel()
		for {
			kind, payload, err := readFrame(sock)
			if err != nil {
				return
			}
			switch kind {
			case frameData:
				if ws.Write(ctx, websocket.MessageBinary, payload) != nil {
					return
				}
			case frameExit:
				exitCode, exited = decodeExit(payload)
				ws.Close(websocket.StatusNormalClosure, "exited")
				return
			}
		}
	}()

	for {
		typ, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		if typ == websocket.MessageBinary {
			if len(data) > 0 {
				t.input()
				if sendSock(frameData, data) != nil {
					return
				}
			}
			continue
		}
		trimmed := bytes.TrimSpace(data)
		if len(trimmed) > 0 && trimmed[0] == '{' {
			var ctrl struct {
				Type string `json:"type"`
				Cols uint16 `json:"cols"`
				Rows uint16 `json:"rows"`
				Data string `json:"data"`
			}
			if json.Unmarshal(trimmed, &ctrl) == nil {
				switch ctrl.Type {
				case "resize":
					if ctrl.Cols > 0 && ctrl.Rows > 0 {
						if sendSock(frameResize, encodeResize(ctrl.Cols, ctrl.Rows)) != nil {
							return
						}
					}
					continue
				case "input":
					if len(ctrl.Data) > 0 {
						t.input()
						if sendSock(frameData, []byte(ctrl.Data)) != nil {
							return
						}
					}
					continue
				}
			}
		}
		if len(data) > 0 {
			t.input()
			if sendSock(frameData, data) != nil {
				return
			}
		}
	}
}
