//go:build browser

package browsertest

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
)

type Fixture struct {
	URL          string `json:"url"`
	WorkspaceURL string `json:"workspaceUrl,omitempty"`
	IDPURL       string `json:"idpUrl,omitempty"`
}

func Dist(t *testing.T, app string) string {
	t.Helper()
	root := os.Getenv("LOFTBOX_E2E_ROOT")
	if root == "" {
		t.Fatal("browser fixtures must be launched by loftdev e2e")
	}
	dir := filepath.Join(root, "web", app, "dist")
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err != nil {
		t.Fatalf("build web/%s before running browser tests: %v", app, err)
	}
	return dir
}

func Serve(t *testing.T, fixture Fixture) {
	t.Helper()
	data, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(os.Stdout, "LOFTBOX_BROWSER_FIXTURE %s\n", data)
	if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
		t.Fatal(err)
	}
}
