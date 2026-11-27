package setup

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"io"
	"os"
)

const (
	familyLocal  = 0x0100
	familyWild   = 0xffff
	cookieScheme = "MIT-MAGIC-COOKIE-1"
	display      = "1"
)

func xauthority(w io.Writer) error {
	cookie := make([]byte, 16)
	if _, err := rand.Read(cookie); err != nil {
		return fmt.Errorf("x cookie: %w", err)
	}
	host, err := os.Hostname()
	if err != nil {
		return fmt.Errorf("x cookie: %w", err)
	}
	return writeXauth(w, host, display, cookie)
}

func writeXauth(w io.Writer, host, display string, cookie []byte) error {
	var out []byte
	for _, entry := range []struct {
		family  uint16
		address string
	}{{familyLocal, host}, {familyWild, ""}} {
		out = binary.BigEndian.AppendUint16(out, entry.family)
		for _, field := range [][]byte{[]byte(entry.address), []byte(display), []byte(cookieScheme), cookie} {
			out = binary.BigEndian.AppendUint16(out, uint16(len(field)))
			out = append(out, field...)
		}
	}
	_, err := w.Write(out)
	return err
}
