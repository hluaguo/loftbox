package vault

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"

	"loftbox/internal/shared/secret"
)

type Op string

const (
	OpCreate Op = "create"
	OpUnlock Op = "unlock"
	OpReset  Op = "reset"
)

type State string

const (
	Absent State = "absent"
	Locked State = "locked"
	Open   State = "open"
)

var (
	ErrWrongKey = errors.New("the key does not open this vault")
	ErrExists   = errors.New("vault already exists")
	ErrAbsent   = errors.New("vault does not exist")
)

const (
	keyLen        = 43
	maxHeaderLen  = 256
	ContainerSize = 256 << 20
)

var (
	keyPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	agentPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,15}$`)
)

func ParseKey(raw []byte) (secret.Value, error) {
	if len(raw) != keyLen || !keyPattern.Match(raw) {
		return secret.Value{}, errors.New("vault key must be 32 bytes in unpadded base64url")
	}
	return secret.New(raw), nil
}

func ValidAgent(name string) bool { return agentPattern.MatchString(name) }

type Paths struct {
	Dir   string
	Mount string
}

func DefaultPaths() Paths {
	return Paths{Dir: "/var/lib/loft/vault", Mount: "/run/loft/vault"}
}

func (p Paths) Container(agent string) string { return filepath.Join(p.Dir, agent+".luks") }

func (p Paths) Target(agent string) string { return filepath.Join(p.Mount, agent) }

func MapperPrefix(agent string) string { return "loft-vault-" + agent + "-" }

func newMapper(agent string) (string, error) {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("mapper name: %w", err)
	}
	return MapperPrefix(agent) + hex.EncodeToString(b[:]), nil
}

func Status(p Paths, agent string) (State, error) {
	if _, err := os.Stat(p.Container(agent)); errors.Is(err, fs.ErrNotExist) {
		return Absent, nil
	} else if err != nil {
		return "", fmt.Errorf("vault %s: %w", agent, err)
	}
	mounted, err := Mountpoint(p.Target(agent))
	if err != nil {
		return "", err
	}
	if mounted {
		return Open, nil
	}
	return Locked, nil
}

func Mountpoint(path string) (bool, error) {
	self, err := os.Stat(path)
	if err != nil {
		return false, fmt.Errorf("stat %s: %w", path, err)
	}
	parent, err := os.Stat(filepath.Dir(path))
	if err != nil {
		return false, fmt.Errorf("stat %s: %w", filepath.Dir(path), err)
	}
	a, aok := self.Sys().(*syscall.Stat_t)
	b, bok := parent.Sys().(*syscall.Stat_t)
	if !aok || !bok {
		return false, errors.New("mountpoint: no device numbers on this platform")
	}
	return a.Dev != b.Dev, nil
}

type header struct {
	Op    Op     `json:"op"`
	Agent string `json:"agent"`
}

type reply struct {
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
}

const (
	codeWrongKey = "wrong-key"
	codeExists   = "exists"
	codeAbsent   = "absent"
)

type Client struct {
	Socket string
}

func (c Client) Do(ctx context.Context, op Op, agent string, key secret.Value) error {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", c.Socket)
	if err != nil {
		return fmt.Errorf("dial vault helper: %w", err)
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(2 * time.Minute))
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Unix(1, 0)) })
	defer stop()
	head, err := json.Marshal(header{Op: op, Agent: agent})
	if err != nil {
		return fmt.Errorf("encode vault request: %w", err)
	}
	var req bytes.Buffer
	req.Write(head)
	req.WriteByte('\n')
	if _, err := key.WriteTo(&req); err != nil {
		return fmt.Errorf("encode vault request: %w", err)
	}
	if _, err := conn.Write(req.Bytes()); err != nil {
		return fmt.Errorf("send vault request: %w", err)
	}
	clear(req.Bytes())
	if uc, ok := conn.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}
	line, err := bufio.NewReader(io.LimitReader(conn, 4096)).ReadBytes('\n')
	if err != nil {
		return fmt.Errorf("read vault reply: %w", err)
	}
	var r reply
	if err := json.Unmarshal(line, &r); err != nil {
		return fmt.Errorf("decode vault reply: %w", err)
	}
	switch r.Code {
	case codeWrongKey:
		return ErrWrongKey
	case codeExists:
		return ErrExists
	case codeAbsent:
		return ErrAbsent
	}
	if r.Error != "" {
		return fmt.Errorf("vault helper: %s", r.Error)
	}
	return nil
}

func readRequest(r io.Reader) (header, secret.Value, error) {
	br := bufio.NewReader(io.LimitReader(r, maxHeaderLen+keyLen+1))
	line, err := br.ReadBytes('\n')
	if err != nil {
		return header{}, secret.Value{}, fmt.Errorf("read vault request: %w", err)
	}
	var h header
	if err := json.Unmarshal(line, &h); err != nil {
		return header{}, secret.Value{}, fmt.Errorf("decode vault request: %w", err)
	}
	raw, err := io.ReadAll(br)
	if err != nil {
		return header{}, secret.Value{}, fmt.Errorf("read vault key: %w", err)
	}
	defer clear(raw)
	if len(raw) == 0 {
		return h, secret.Value{}, nil
	}
	key, err := ParseKey(raw)
	if err != nil {
		return header{}, secret.Value{}, err
	}
	return h, key, nil
}

func writeReply(w io.Writer, err error) error {
	var r reply
	switch {
	case err == nil:
	case errors.Is(err, ErrWrongKey):
		r = reply{Error: err.Error(), Code: codeWrongKey}
	case errors.Is(err, ErrExists):
		r = reply{Error: err.Error(), Code: codeExists}
	case errors.Is(err, ErrAbsent):
		r = reply{Error: err.Error(), Code: codeAbsent}
	default:
		r = reply{Error: err.Error()}
	}
	data, mErr := json.Marshal(r)
	if mErr != nil {
		return fmt.Errorf("encode vault reply: %w", mErr)
	}
	_, wErr := w.Write(append(data, '\n'))
	return wErr
}

type Control struct {
	Paths  Paths
	Client Client
}

func (c Control) Status(agent string) (State, error) { return Status(c.Paths, agent) }

func (c Control) Do(ctx context.Context, op Op, agent string, key secret.Value) error {
	return c.Client.Do(ctx, op, agent, key)
}
