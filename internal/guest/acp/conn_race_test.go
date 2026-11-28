package acp_test

import (
	"path/filepath"
	"testing"

	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/addr"
)

func TestPeerThatClosesAtDialDoesNotRaceTheConnection(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "agent.sock")
	ln, err := addr.ListenUnix(t.Context(), sock)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			_ = c.Close()
		}
	}()

	mgr, _ := newTestManager(t, []setup.RuntimeAgent{{
		Name:   "loft",
		Label:  "Loft",
		SignIn: "gateway",
		Socket: sock,
	}}, nil, nil)

	for range 200 {
		_, _ = mgr.NewSession(t.Context(), "loft", "race")
	}
}
