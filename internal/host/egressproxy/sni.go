package egressproxy

import (
	"bytes"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"time"
)

var errHelloRead = errors.New("client hello captured")

type recordingConn struct {
	net.Conn
	r   io.Reader
	buf bytes.Buffer
}

func (c *recordingConn) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.buf.Write(p[:n])
	return n, err
}

func (c *recordingConn) Write(p []byte) (int, error) { return 0, errHelloRead }

func readClientHello(conn net.Conn, r io.Reader, timeout time.Duration) (string, []byte, error) {
	if err := conn.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		return "", nil, err
	}
	defer conn.SetReadDeadline(time.Time{})
	rec := &recordingConn{Conn: conn, r: r}
	var sni string
	seen := false
	err := tls.Server(rec, &tls.Config{
		GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			sni, seen = hello.ServerName, true
			return nil, errHelloRead
		},
	}).Handshake()
	if !seen {
		return "", rec.buf.Bytes(), errors.Join(errors.New("no TLS ClientHello"), err)
	}
	return sni, rec.buf.Bytes(), nil
}
