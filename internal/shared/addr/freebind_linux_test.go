package addr_test

import (
	"testing"

	"loftbox/internal/shared/addr"
)

func TestListenTAPBeforeTheAddressExists(t *testing.T) {
	ln, err := addr.Listen(t.Context(), addr.TAPHost(addr.Slot(200), 18080))
	if err != nil {
		t.Fatalf("freebind listen: %v", err)
	}
	ln.Close()
}
