package portal

import (
	"bytes"
	"errors"
	"io"
	"strings"
	"testing"
)

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) { return 0, errors.New("no entropy") }

type shortReader struct{ done bool }

func (s *shortReader) Read(p []byte) (int, error) {
	if s.done {
		return 0, io.EOF
	}
	s.done = true
	copy(p, []byte("short"))
	return 5, nil
}

func TestNewTokenRefusesAShortOrFailedSource(t *testing.T) {
	if tok, err := newToken(failingReader{}); err == nil || tok != "" {
		t.Fatalf("failing source gave %q, %v", tok, err)
	}
	if tok, err := newToken(&shortReader{}); err == nil || tok != "" {
		t.Fatalf("short source gave %q, %v", tok, err)
	}
	raw := bytes.Repeat([]byte{0x2a}, 32)
	tok, err := newToken(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if len(tok) != 43 || strings.ContainsAny(tok, "+/=") {
		t.Fatalf("token %q is not 32 bytes of unpadded base64url", tok)
	}
	again, err := newToken(bytes.NewReader(raw))
	if err != nil || again != tok {
		t.Fatalf("token is not a function of the source: %q %v", again, err)
	}
}

func TestNewPendingRefusesAFailedSource(t *testing.T) {
	state, login, err := newPending("corp")
	if err != nil || state == "" || login.nonce == "" || login.verifier == "" || login.provider != "corp" {
		t.Fatalf("pending login: %q %+v %v", state, login, err)
	}
	if state == login.nonce || login.nonce == login.verifier || state == login.verifier {
		t.Fatal("state, nonce and verifier repeat")
	}
}
