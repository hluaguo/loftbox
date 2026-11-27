package a

import (
	"context"
	"net"
	"net/http"
)

func F(ctx context.Context) {
	_, _ = net.Listen("tcp", "127.0.0.1:0") // want "listeners are built only by internal/shared/addr"
	var lc net.ListenConfig
	_, _ = lc.Listen(ctx, "tcp", "127.0.0.1:0") // want "listeners are built only by internal/shared/addr"
	_ = http.ListenAndServe("127.0.0.1:1", nil) // want "listeners are built only by internal/shared/addr"
	var s *http.Server
	_ = s.ListenAndServe() // want "listeners are built only by internal/shared/addr"
	_ = s.Serve(nil)
	_ = ":8080" // want "wildcard listen address"
	_ = "0.0.0.0" // want "wildcard listen address"
	_ = "0.0.0.0:80" // want "wildcard listen address"
	_ = "[::]:80" // want "wildcard listen address"
	_ = "::" // want "wildcard listen address"
	_ = ":"
	_ = "0.0.0.0:" // want "wildcard listen address"
	_ = "127.0.0.1:80"
	_ = "a:b"
}
