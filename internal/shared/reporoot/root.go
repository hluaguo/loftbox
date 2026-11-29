package reporoot

import (
	"errors"
	"os"
	"path/filepath"
)

func Find(dir string) (string, error) {
	for {
		if _, err := os.Stat(filepath.Join(dir, "flake.nix")); err == nil {
			if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
				return dir, nil
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("not inside the loftbox repository (no flake.nix and go.mod above the working directory)")
		}
		dir = parent
	}
}
