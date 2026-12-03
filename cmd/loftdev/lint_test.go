package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestGoLintIgnoresLocalToolchains(t *testing.T) {
	root := t.TempDir()
	for name, data := range map[string]string{
		"go.mod":                          "module example.test/smoke\n\ngo 1.27.3\n",
		"cmd/main.go":                     "package main\n\nfunc main() {}\n",
		".lab/toolchain/invalid.go":       "not Go source",
		"node_modules/fixture/invalid.go": "not Go source",
		"node_modules/go.mod":             "module example.test/dependency\n\ngo 1.27.3\n",
	} {
		dest := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dest, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	e := &env{root: root, stdout: io.Discard, stderr: io.Discard}
	if err := runLint(context.Background(), e, []string{"--only", "go"}); err != nil {
		t.Fatalf("project lint traversed local dependencies: %v", err)
	}
}
