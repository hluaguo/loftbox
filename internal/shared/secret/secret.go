package secret

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
)

const redacted = "[redacted]"

var ErrMarshal = errors.New("secret.Value cannot be marshaled")

type Value struct{ b []byte }

func New(b []byte) Value {
	return Value{b: bytes.Clone(b)}
}

func Generate(n int) (Value, error) {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		return Value{}, fmt.Errorf("generate secret: %w", err)
	}
	return Value{b: []byte(base64.RawURLEncoding.EncodeToString(raw))}, nil
}

func Read(r io.Reader, limit int64) (Value, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return Value{}, fmt.Errorf("read secret: %w", err)
	}
	if int64(len(data)) > limit {
		return Value{}, fmt.Errorf("secret longer than %d bytes", limit)
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return Value{}, errors.New("empty secret")
	}
	return Value{b: data}, nil
}

func ReadFile(path string) (Value, error) {
	f, err := os.Open(path)
	if err != nil {
		return Value{}, fmt.Errorf("open secret: %w", err)
	}
	defer f.Close()
	v, err := Read(f, 64<<10)
	if err != nil {
		return Value{}, fmt.Errorf("%s: %w", path, err)
	}
	return v, nil
}

func FromRequest(r *http.Request) (Value, bool) {
	if auth := r.Header.Get("Authorization"); auth != "" {
		token, ok := strings.CutPrefix(auth, "Bearer ")
		token = strings.TrimSpace(token)
		return Value{b: []byte(token)}, ok && token != ""
	}
	if key := strings.TrimSpace(r.Header.Get("X-Api-Key")); key != "" {
		return Value{b: []byte(key)}, true
	}
	return Value{}, false
}

func (v Value) IsZero() bool { return len(v.b) == 0 }

func (v Value) Equal(other Value) bool {
	return len(v.b) > 0 && subtle.ConstantTimeCompare(v.b, other.b) == 1
}

func (v Value) EqualString(other string) bool {
	return len(v.b) > 0 && subtle.ConstantTimeCompare(v.b, []byte(other)) == 1
}

func (v Value) Hash() string {
	sum := sha256.Sum256(v.b)
	return hex.EncodeToString(sum[:])
}

func (v Value) HMAC(parts ...string) Value {
	mac := hmac.New(sha256.New, v.b)
	for i, part := range parts {
		if i > 0 {
			_, _ = mac.Write([]byte{0})
		}
		_, _ = io.WriteString(mac, part)
	}
	return Value{b: []byte(hex.EncodeToString(mac.Sum(nil)))}
}

func (v Value) SetHeader(h http.Header, name, prefix string) {
	h.Set(name, prefix+string(v.b))
}

func (v Value) SetBasicAuth(h http.Header, user string) {
	cred := url.QueryEscape(user) + ":" + url.QueryEscape(string(v.b))
	h.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(cred)))
}

func (v Value) WriteTo(w io.Writer) (int64, error) {
	n, err := w.Write(v.b)
	return int64(n), err
}

func (v Value) WriteJSONString(w io.Writer) error {
	data, err := json.Marshal(string(v.b))
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func (v Value) WriteFile(path string, perm os.FileMode) error {
	return os.WriteFile(path, append(bytes.Clone(v.b), '\n'), perm)
}

func (v Value) String() string { return redacted }

func (v Value) GoString() string { return redacted }

func (v Value) Format(f fmt.State, _ rune) { _, _ = io.WriteString(f, redacted) }

func (v Value) LogValue() slog.Value { return slog.StringValue(redacted) }

func (v Value) MarshalJSON() ([]byte, error) { return nil, ErrMarshal }

func (v Value) MarshalText() ([]byte, error) { return nil, ErrMarshal }
