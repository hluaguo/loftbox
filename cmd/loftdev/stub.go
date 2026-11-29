package main

import (
	"context"
	"flag"
	"fmt"

	"loftbox/gateway/stub"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
)

func runStub(ctx context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("stub-provider", flag.ContinueOnError)
	at := fs.String("listen", addr.Loopback(addr.StubProviderPort).String(), "listen address")
	if err := fs.Parse(args); err != nil {
		return err
	}
	bind, err := addr.Parse(*at)
	if err != nil {
		return err
	}
	ln, err := addr.Listen(ctx, bind)
	if err != nil {
		return err
	}
	fmt.Fprintln(e.stderr, "stub provider serving on", *at)
	return httpx.Serve(ctx, ln, stub.New().Handler())
}
