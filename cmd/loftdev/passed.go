package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const pricesOverride = "LOFTBOX_TEST_PRICES_FILE"

var (
	oxlintTestInputs = []string{oxlintDir}
	webTestInputs    = []string{"web", "gateway/prices.json"}
)

func (e *env) unlessPassed(name string, inputs []string, f func() error) error {
	if os.Getenv(pricesOverride) != "" {
		return f()
	}
	before, err := e.fingerprint(inputs)
	if err != nil {
		return err
	}
	record := e.lab("passed", strings.ReplaceAll(name, "/", "-"))
	if last, err := os.ReadFile(record); err == nil && string(last) == before {
		fmt.Fprintf(e.stdout, "   %s unchanged since it last passed; loftdev check without --fast runs it again\n", name)
		return nil
	}
	if err := f(); err != nil {
		return err
	}
	after, err := e.fingerprint(inputs)
	if err != nil {
		return err
	}
	if after != before {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(record), 0o700); err != nil {
		return fmt.Errorf("record directory: %w", err)
	}
	if err := os.WriteFile(record, []byte(after), 0o600); err != nil {
		return fmt.Errorf("record %s: %w", name, err)
	}
	return nil
}

func (e *env) fingerprint(inputs []string) (string, error) {
	h := sha256.New()
	if err := hashNode(h); err != nil {
		return "", err
	}
	for _, input := range inputs {
		err := filepath.WalkDir(filepath.Join(e.root, input), func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if d.Name() == "node_modules" || d.Name() == "dist" {
					return filepath.SkipDir
				}
				return nil
			}
			content, err := os.ReadFile(path)
			if err != nil {
				return fmt.Errorf("read input: %w", err)
			}
			fmt.Fprintf(h, "%s\x00%x\x00", path, sha256.Sum256(content))
			return nil
		})
		if err != nil {
			return "", fmt.Errorf("fingerprint %s: %w", input, err)
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func hashNode(h io.Writer) error {
	path, err := exec.LookPath("node")
	if errors.Is(err, exec.ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find node: %w", err)
	}
	if path, err = filepath.EvalSymlinks(path); err != nil {
		return fmt.Errorf("resolve node: %w", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("stat node: %w", err)
	}
	fmt.Fprintf(h, "%s\x00%d\x00%d\x00", path, info.Size(), info.ModTime().UnixNano())
	return nil
}
