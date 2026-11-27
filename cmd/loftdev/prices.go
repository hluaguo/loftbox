package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"loftbox/gateway"
)

func runGen(_ context.Context, e *env, args []string) error {
	if len(args) == 0 || args[0] != "prices" {
		return errors.New("usage: loftdev gen prices -from <pi-ai package dir> [-check]")
	}
	fs := flag.NewFlagSet("gen prices", flag.ContinueOnError)
	from := fs.String("from", "", "extracted @earendil-works/pi-ai package directory")
	check := fs.Bool("check", false, "fail if gateway/prices.json differs instead of writing it")
	out := fs.String("out", "", "prices file (default gateway/prices.json in the repository)")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if *out == "" {
		if err := e.needRoot(); err != nil {
			return err
		}
		*out = filepath.Join(e.root, "gateway", "prices.json")
	}
	if *from == "" {
		return errors.New("-from is required")
	}
	manifest, err := os.ReadFile(filepath.Join(*from, "package.json"))
	if err != nil {
		return fmt.Errorf("pi-ai package.json: %w", err)
	}
	var pkg struct {
		Name    string `json:"name"`
		Version string `json:"version"`
	}
	if err := json.Unmarshal(manifest, &pkg); err != nil {
		return fmt.Errorf("pi-ai package.json: %w", err)
	}
	if pkg.Name != "@earendil-works/pi-ai" {
		return fmt.Errorf("%s is %q, not @earendil-works/pi-ai", *from, pkg.Name)
	}
	data, err := gateway.GeneratePrices(os.DirFS(filepath.Join(*from, "dist", "providers", "data")), pkg.Version)
	if err != nil {
		return err
	}
	if *check {
		current, err := os.ReadFile(*out)
		if err != nil {
			return fmt.Errorf("read %s: %w", *out, err)
		}
		if !bytes.Equal(current, data) {
			return fmt.Errorf("%s is stale for pi-ai %s: run loftdev gen prices -from <pi-ai %s>", *out, pkg.Version, pkg.Version)
		}
		fmt.Fprintf(e.stdout, "%s matches pi-ai %s\n", *out, pkg.Version)
		return nil
	}
	if err := os.WriteFile(*out, data, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", *out, err)
	}
	fmt.Fprintf(e.stdout, "wrote %s from pi-ai %s\n", *out, pkg.Version)
	return nil
}
