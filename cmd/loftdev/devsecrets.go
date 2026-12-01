package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"loftbox/internal/shared/secret"
)

const (
	devEnvFile      = ".dev.env"
	deepSeekKeyName = "DEEPSEEK_API_KEY"
)

func withoutDeepSeekKey(environ []string) []string {
	return slices.DeleteFunc(slices.Clone(environ), func(entry string) bool {
		return strings.HasPrefix(entry, deepSeekKeyName+"=")
	})
}

func readDeepSeekKey(root string) (secret.Value, error) {
	f, err := os.Open(filepath.Join(root, devEnvFile))
	if errors.Is(err, os.ErrNotExist) {
		return secret.Value{}, errors.New("create .dev.env in the repository root with DEEPSEEK_API_KEY=<your key>")
	}
	if err != nil {
		return secret.Value{}, fmt.Errorf("open .dev.env: %w", err)
	}
	defer f.Close()
	return parseDeepSeekKey(f)
}

func parseDeepSeekKey(r io.Reader) (secret.Value, error) {
	scan := bufio.NewScanner(r)
	var key secret.Value
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		name, raw, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(name) != deepSeekKeyName {
			continue
		}
		if !key.IsZero() {
			return secret.Value{}, errors.New("DEEPSEEK_API_KEY is set more than once in .dev.env")
		}
		value, ok := dotenvValue(raw)
		if !ok {
			return secret.Value{}, errors.New("DEEPSEEK_API_KEY in .dev.env must contain one non-empty key")
		}
		key = secret.New([]byte(value))
	}
	if err := scan.Err(); err != nil {
		return secret.Value{}, fmt.Errorf("read .dev.env: %w", err)
	}
	if key.IsZero() {
		return secret.Value{}, errors.New("set DEEPSEEK_API_KEY in .dev.env")
	}
	return key, nil
}

func dotenvValue(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", false
	}
	if raw[0] == '\'' || raw[0] == '"' {
		value, tail, ok := strings.Cut(raw[1:], raw[:1])
		tail = strings.TrimSpace(tail)
		if !ok || (tail != "" && !strings.HasPrefix(tail, "#")) {
			return "", false
		}
		raw = value
	} else {
		value, _, _ := strings.Cut(raw, "#")
		raw = strings.TrimSpace(value)
	}
	if raw == "" || strings.ContainsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\'' || r == '"'
	}) {
		return "", false
	}
	return raw, true
}
