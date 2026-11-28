package acp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
)

const MaxLineBytes = 16 << 20

var errMessageTooLarge = errors.New("message too large")

type NotifyFunc func(c *Conn, method string, params json.RawMessage)

type RequestFunc func(ctx context.Context, c *Conn, method string, params json.RawMessage) (any, error)

type CloseFunc func(c *Conn, err error)

type rpcReply struct {
	result json.RawMessage
	err    error
}

type Conn struct {
	rw      io.ReadWriteCloser
	peer    string
	writeMu sync.Mutex
	pendMu  sync.Mutex
	pending map[string]chan rpcReply
	nextID  atomic.Int64

	onNotify  NotifyFunc
	onRequest RequestFunc
	onClose   CloseFunc

	done      chan struct{}
	readDone  chan struct{}
	closeOnce sync.Once
	cancelAll context.CancelFunc
	reqCtx    context.Context
	reqWG     sync.WaitGroup
}

func DialUnix(dialCtx, connCtx context.Context, socket string, onNotify NotifyFunc, onRequest RequestFunc, onClose CloseFunc) (*Conn, error) {
	var d net.Dialer
	nc, err := d.DialContext(dialCtx, "unix", socket)
	if err != nil {
		return nil, fmt.Errorf("dial acp socket %s: %w", socket, err)
	}
	return newConn(connCtx, nc, agentFromSocket(socket), onNotify, onRequest, onClose), nil
}

func NewConn(ctx context.Context, rw io.ReadWriteCloser, onNotify NotifyFunc, onRequest RequestFunc, onClose CloseFunc) *Conn {
	return newConn(ctx, rw, "", onNotify, onRequest, onClose)
}

func agentFromSocket(socket string) string {
	return strings.TrimSuffix(filepath.Base(socket), ".sock")
}

func newConn(ctx context.Context, rw io.ReadWriteCloser, peer string, onNotify NotifyFunc, onRequest RequestFunc, onClose CloseFunc) *Conn {
	reqCtx, cancelAll := context.WithCancel(ctx)
	c := &Conn{
		rw:        rw,
		peer:      peer,
		pending:   make(map[string]chan rpcReply),
		onNotify:  onNotify,
		onRequest: onRequest,
		onClose:   onClose,
		done:      make(chan struct{}),
		readDone:  make(chan struct{}),
		cancelAll: cancelAll,
		reqCtx:    reqCtx,
	}
	go c.readLoop()
	return c
}

func (c *Conn) Done() <-chan struct{} {
	return c.done
}

func (c *Conn) waitReadLoop() {
	<-c.readDone
}

func (c *Conn) Close() error {
	var closeErr error
	c.closeOnce.Do(func() {
		c.cancelAll()
		closeErr = c.rw.Close()
		close(c.done)
	})
	return closeErr
}

func (c *Conn) Call(ctx context.Context, method string, params any, out any) error {
	idNum := c.nextID.Add(1)
	idRaw := json.RawMessage(strconv.AppendInt(nil, idNum, 10))
	idKey := string(idRaw)

	rawParams, err := marshalOptional(params)
	if err != nil {
		return fmt.Errorf("marshal %s params: %w", method, err)
	}

	ch := make(chan rpcReply, 1)
	c.pendMu.Lock()
	select {
	case <-c.done:
		c.pendMu.Unlock()
		return errors.New("acp connection closed")
	default:
	}
	c.pending[idKey] = ch
	c.pendMu.Unlock()

	msg := rpcMessage{
		JSONRPC: "2.0",
		ID:      idRaw,
		Method:  method,
		Params:  rawParams,
	}
	if err := c.writeMessage(msg); err != nil {
		c.dropPending(idKey)
		return fmt.Errorf("send %s: %w", method, err)
	}

	select {
	case rep := <-ch:
		if rep.err != nil {
			return rep.err
		}
		if out != nil && len(bytes.TrimSpace(rep.result)) > 0 {
			if err := json.Unmarshal(rep.result, out); err != nil {
				return fmt.Errorf("decode %s result: %w", method, err)
			}
		}
		return nil
	case <-c.done:
		c.dropPending(idKey)
		return errors.New("acp connection closed")
	case <-ctx.Done():
		c.dropPending(idKey)
		return ctx.Err()
	}
}

func (c *Conn) Notify(method string, params any) error {
	rawParams, err := marshalOptional(params)
	if err != nil {
		return fmt.Errorf("marshal %s params: %w", method, err)
	}
	return c.writeMessage(rpcMessage{
		JSONRPC: "2.0",
		Method:  method,
		Params:  rawParams,
	})
}

func (c *Conn) dropPending(key string) {
	c.pendMu.Lock()
	delete(c.pending, key)
	c.pendMu.Unlock()
}

func (c *Conn) writeMessage(msg rpcMessage) error {
	data, err := json.Marshal(msg)
	if err != nil {
		return fmt.Errorf("marshal rpc message: %w", err)
	}
	data = append(data, '\n')
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	for len(data) > 0 {
		n, werr := c.rw.Write(data)
		if werr != nil {
			return fmt.Errorf("write rpc message: %w", werr)
		}
		data = data[n:]
	}
	return nil
}

func (c *Conn) readLoop() {
	defer close(c.readDone)
	reader := bufio.NewReaderSize(c.rw, 64*1024)
	var loopErr error
	for {
		line, err := readLine(reader)
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			var msg rpcMessage
			if uerr := json.Unmarshal(trimmed, &msg); uerr == nil {
				c.dispatch(msg)
			}
		}
		if errors.Is(err, errMessageTooLarge) {
			loopErr = fmt.Errorf("acp agent %q: %w (limit %d bytes)", c.peer, errMessageTooLarge, MaxLineBytes)
			slog.Default().Warn("acp message over limit", "agent", c.peer, "limit", MaxLineBytes)
			break
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				loopErr = err
			}
			break
		}
	}
	c.failAllPending(loopErr)
	_ = c.Close()
	if c.onClose != nil {
		c.onClose(c, loopErr)
	}
}

func readLine(reader *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		chunk, err := reader.ReadSlice('\n')
		limit := MaxLineBytes
		if err == nil {
			limit = MaxLineBytes + 1
		}
		if len(line)+len(chunk) > limit {
			return nil, errMessageTooLarge
		}
		if err == nil {
			if line == nil {
				return chunk, nil
			}
			return appendLine(line, chunk), nil
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			if line == nil {
				return chunk, err
			}
			return appendLine(line, chunk), err
		}
		line = appendLine(line, chunk)
	}
}

func appendLine(line, chunk []byte) []byte {
	need := len(line) + len(chunk)
	if need <= cap(line) {
		return append(line, chunk...)
	}
	grown := make([]byte, len(line), min(max(need, 2*cap(line)), MaxLineBytes+1))
	copy(grown, line)
	return append(grown, chunk...)
}

func (c *Conn) dispatch(msg rpcMessage) {
	idTrim := bytes.TrimSpace(msg.ID)
	hasID := len(idTrim) > 0 && !bytes.Equal(idTrim, []byte("null"))
	switch {
	case msg.Method != "" && hasID:
		c.reqWG.Add(1)
		go func() {
			defer c.reqWG.Done()
			c.handleRequest(msg.ID, msg.Method, msg.Params)
		}()
	case msg.Method != "":
		if c.onNotify != nil {
			c.onNotify(c, msg.Method, msg.Params)
		}
	case hasID:
		c.pendMu.Lock()
		ch, ok := c.pending[string(idTrim)]
		if ok {
			delete(c.pending, string(idTrim))
		}
		c.pendMu.Unlock()
		if ok {
			var rerr error
			if msg.Error != nil {
				rerr = msg.Error
			}
			ch <- rpcReply{result: msg.Result, err: rerr}
		}
	}
}

func (c *Conn) handleRequest(id json.RawMessage, method string, params json.RawMessage) {
	if c.onRequest == nil {
		_ = c.writeMessage(rpcMessage{
			JSONRPC: "2.0",
			ID:      id,
			Error:   &RPCError{Code: -32601, Message: "method not found"},
		})
		return
	}
	res, err := c.onRequest(c.reqCtx, c, method, params)
	if err != nil {
		var rpcErr *RPCError
		if !errors.As(err, &rpcErr) {
			rpcErr = &RPCError{Code: -32603, Message: err.Error()}
		}
		_ = c.writeMessage(rpcMessage{
			JSONRPC: "2.0",
			ID:      id,
			Error:   rpcErr,
		})
		return
	}
	raw, merr := json.Marshal(res)
	if merr != nil {
		_ = c.writeMessage(rpcMessage{
			JSONRPC: "2.0",
			ID:      id,
			Error:   &RPCError{Code: -32603, Message: merr.Error()},
		})
		return
	}
	_ = c.writeMessage(rpcMessage{
		JSONRPC: "2.0",
		ID:      id,
		Result:  raw,
	})
}

func (c *Conn) failAllPending(err error) {
	if err == nil {
		err = errors.New("acp connection closed")
	}
	c.pendMu.Lock()
	defer c.pendMu.Unlock()
	for k, ch := range c.pending {
		delete(c.pending, k)
		ch <- rpcReply{err: err}
	}
}

func marshalOptional(v any) (json.RawMessage, error) {
	if v == nil {
		return nil, nil
	}
	data, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return data, nil
}
