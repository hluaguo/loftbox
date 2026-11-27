package repo

import (
	"bytes"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const NoShell = "noshell"

var shellNix = regexp.MustCompile(`\bwriteShell(Script|Application)\w*\b`)

var skipDirs = map[string]bool{".git": true, "node_modules": true, ".lab": true, ".lab-ssh": true, "dist": true}

type Finding struct {
	Rule    string
	Path    string
	Message string
}

func Walk(root string, visit func(rel string, data []byte) error) error {
	return filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return fmt.Errorf("relative path: %w", err)
		}
		if d.IsDir() {
			if skipDirs[d.Name()] || strings.HasPrefix(d.Name(), "result") {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read %s: %w", rel, err)
		}
		return visit(filepath.ToSlash(rel), data)
	})
}

func Shell(rel string, data []byte) []Finding {
	var out []Finding
	if strings.HasSuffix(rel, ".sh") || strings.HasSuffix(rel, ".bash") {
		out = append(out, Finding{NoShell, rel, "shell scripts are banned: add a loftdev command"})
	}
	if bytes.HasPrefix(data, []byte("#!")) {
		out = append(out, Finding{NoShell, rel, "shebang line: tooling is Go (loftdev)"})
	}
	if strings.HasSuffix(rel, ".nix") && shellNix.Match(data) {
		out = append(out, Finding{NoShell, rel, "writeShellScript*: run a Go binary instead"})
	}
	return out
}
