package pty

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

const (
	frameData   byte = 1
	frameResize byte = 2
	frameExec   byte = 3
	frameExit   byte = 4
	maxFrameLen      = 1 << 20
)

type Exec struct {
	Args []string          `json:"args"`
	Env  map[string]string `json:"env,omitempty"`
}

func (e Exec) environ() ([]string, error) {
	out := make([]string, 0, len(e.Env))
	for k, v := range e.Env {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, 0) {
			return nil, fmt.Errorf("invalid exec env %q", k)
		}
		out = append(out, k+"="+v)
	}
	return out, nil
}

func readExec(r io.Reader) (Exec, error) {
	kind, payload, err := readFrame(r)
	if err != nil {
		return Exec{}, fmt.Errorf("read exec frame: %w", err)
	}
	if kind != frameExec {
		return Exec{}, fmt.Errorf("first frame is %d, want exec", kind)
	}
	var e Exec
	if err := json.Unmarshal(payload, &e); err != nil {
		return Exec{}, fmt.Errorf("decode exec frame: %w", err)
	}
	for _, a := range e.Args {
		if strings.ContainsRune(a, 0) {
			return Exec{}, errors.New("exec arg contains NUL")
		}
	}
	return e, nil
}

func encodeExit(code int) []byte {
	var buf [4]byte
	binary.BigEndian.PutUint32(buf[:], uint32(int32(code)))
	return buf[:]
}

func decodeExit(payload []byte) (int, bool) {
	if len(payload) != 4 {
		return 0, false
	}
	return int(int32(binary.BigEndian.Uint32(payload))), true
}

func writeFrame(w io.Writer, kind byte, payload []byte) error {
	var hdr [5]byte
	hdr[0] = kind
	binary.BigEndian.PutUint32(hdr[1:], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(payload) == 0 {
		return nil
	}
	_, err := w.Write(payload)
	return err
}

func readFrame(r io.Reader) (byte, []byte, error) {
	var hdr [5]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(hdr[1:])
	if n > maxFrameLen {
		return 0, nil, fmt.Errorf("pty frame too large: %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return 0, nil, err
	}
	return hdr[0], buf, nil
}

func encodeResize(cols, rows uint16) []byte {
	var buf [4]byte
	binary.BigEndian.PutUint16(buf[:2], cols)
	binary.BigEndian.PutUint16(buf[2:], rows)
	return buf[:]
}

func decodeResize(payload []byte) (cols, rows uint16, err error) {
	if len(payload) != 4 {
		return 0, 0, errors.New("invalid resize frame")
	}
	return binary.BigEndian.Uint16(payload[:2]), binary.BigEndian.Uint16(payload[2:]), nil
}
