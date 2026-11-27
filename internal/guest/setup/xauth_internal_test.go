package setup

import (
	"bytes"
	"testing"
)

func TestWriteXauthCoversLocalAndWildcardClients(t *testing.T) {
	var b bytes.Buffer
	cookie := bytes.Repeat([]byte{0xab}, 16)
	if err := writeXauth(&b, "loft", "1", cookie); err != nil {
		t.Fatal(err)
	}
	tail := append([]byte{0, 1, '1', 0, 18}, []byte("MIT-MAGIC-COOKIE-1")...)
	tail = append(append(tail, 0, 16), cookie...)
	want := append([]byte{0x01, 0x00, 0, 4, 'l', 'o', 'f', 't'}, tail...)
	want = append(append(want, 0xff, 0xff, 0, 0), tail...)
	if !bytes.Equal(b.Bytes(), want) {
		t.Fatalf("got % x\nwant % x", b.Bytes(), want)
	}
}
