package secret_test

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loftbox/internal/shared/secret"
)

func TestValueNeverPrints(t *testing.T) {
	v := secret.New([]byte("sk-live"))
	var buf bytes.Buffer
	if _, err := v.WriteTo(&buf); err != nil || buf.String() != "sk-live" {
		t.Fatalf("WriteTo = %q, %v", buf.String(), err)
	}
	for _, got := range []string{v.String(), v.GoString(), v.LogValue().String()} {
		if strings.Contains(got, "sk-live") {
			t.Fatalf("leaked %q", got)
		}
	}
	if _, err := json.Marshal(struct{ K secret.Value }{v}); !errors.Is(err, secret.ErrMarshal) {
		t.Fatalf("json.Marshal err = %v", err)
	}
}

func TestEqual(t *testing.T) {
	a := secret.New([]byte("k1"))
	if !a.Equal(secret.New([]byte("k1"))) || a.Equal(secret.New([]byte("k2"))) {
		t.Fatal("Equal mismatch")
	}
	if (secret.Value{}).Equal(secret.Value{}) {
		t.Fatal("two empty secrets compare equal")
	}
	if !a.EqualString("k1") || a.EqualString("") {
		t.Fatal("EqualString mismatch")
	}
}

func TestFromRequest(t *testing.T) {
	cases := []struct {
		header, value string
		want          string
		ok            bool
	}{
		{"Authorization", "Bearer abc", "abc", true},
		{"Authorization", "Basic abc", "", false},
		{"Authorization", "Bearer ", "", false},
		{"X-Api-Key", "xyz", "xyz", true},
		{"X-Other", "xyz", "", false},
	}
	for _, c := range cases {
		r, err := http.NewRequest(http.MethodGet, "http://x", nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set(c.header, c.value)
		v, ok := secret.FromRequest(r)
		if ok != c.ok || (ok && !v.EqualString(c.want)) {
			t.Errorf("%s=%q: ok=%v", c.header, c.value, ok)
		}
	}
}

func TestReadFileTrimsAndLimits(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "k")
	if err := os.WriteFile(path, []byte("  key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	v, err := secret.ReadFile(path)
	if err != nil || !v.EqualString("key") {
		t.Fatalf("ReadFile: %v", err)
	}
	if err := os.WriteFile(path, []byte("\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := secret.ReadFile(path); err == nil {
		t.Fatal("empty secret accepted")
	}
	if _, err := secret.Read(strings.NewReader("abcdef"), 3); err == nil {
		t.Fatal("oversized secret accepted")
	}
}

func TestGenerateAndHeader(t *testing.T) {
	a, err := secret.Generate(32)
	if err != nil {
		t.Fatal(err)
	}
	b, err := secret.Generate(32)
	if err != nil {
		t.Fatal(err)
	}
	if a.Equal(b) || a.Hash() == b.Hash() || len(a.Hash()) != 64 {
		t.Fatal("generated secrets collide")
	}
	h := http.Header{}
	a.SetHeader(h, "Authorization", "Bearer ")
	if !strings.HasPrefix(h.Get("Authorization"), "Bearer ") || len(h.Get("Authorization")) != len("Bearer ")+43 {
		t.Fatalf("header %q", h.Get("Authorization"))
	}
}

func TestSetBasicAuthEscapes(t *testing.T) {
	h := http.Header{}
	secret.New([]byte("p@ss:w/rd")).SetBasicAuth(h, "client:id")
	r := &http.Request{Header: h}
	user, pass, ok := r.BasicAuth()
	if !ok || user != "client%3Aid" || pass != "p%40ss%3Aw%2Frd" {
		t.Fatalf("basic auth %q %q %v", user, pass, ok)
	}
}

func TestHMACAndWriteJSONString(t *testing.T) {
	key := secret.New([]byte("egress-identity-secret"))
	tok := key.HMAC("t_abc", "loft")
	mac := hmac.New(sha256.New, []byte("egress-identity-secret"))
	mac.Write([]byte("t_abc\x00loft"))
	want := hex.EncodeToString(mac.Sum(nil))
	if !tok.EqualString(want) {
		t.Fatal("HMAC mismatch")
	}
	if tok.Equal(key.HMAC("t_abc", "terminal")) || tok.Equal(key.HMAC("t_other", "loft")) {
		t.Fatal("HMAC did not distinguish inputs")
	}
	var buf bytes.Buffer
	if err := tok.WriteJSONString(&buf); err != nil {
		t.Fatal(err)
	}
	var decoded string
	if err := json.Unmarshal(buf.Bytes(), &decoded); err != nil || decoded != want {
		t.Fatalf("WriteJSONString = %s (%v)", buf.String(), err)
	}
}
