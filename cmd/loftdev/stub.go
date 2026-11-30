package main

import (
	"context"
	_ "embed"
	"flag"
	"fmt"

	"loftbox/gateway"
	"loftbox/gateway/stub"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
)

//go:embed stub-models.json
var stubModelCatalog []byte

func fixtureBaseURL(api gateway.API, base string) string {
	if api == gateway.Messages {
		return base
	}
	return base + "/v1"
}

func stubModels(base string) ([]gateway.Model, error) {
	catalog, err := gateway.LoadPrices(stubModelCatalog)
	if err != nil {
		return nil, err
	}
	for i := range catalog.Models {
		catalog.Models[i].BaseURL = fixtureBaseURL(catalog.Models[i].API, base)
	}
	return catalog.Models, nil
}

func runStub(ctx context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("stub-provider", flag.ContinueOnError)
	at := fs.String("listen", addr.Loopback(addr.StubProviderPort).String(), "listen address")
	textOnly := fs.Bool("text-only", false, "return text only, without requesting tools")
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
	s := stub.New()
	if *textOnly {
		s = stub.NewTextOnly()
	}
	return httpx.Serve(ctx, ln, s.Handler())
}
