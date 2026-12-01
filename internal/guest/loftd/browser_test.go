//go:build browser

package loftd_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/loftd"
	"loftbox/internal/guest/pty"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/browsertest"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

func browserFiles(t *testing.T, root string) {
	t.Helper()
	for path, content := range map[string]string{
		"notes.md":           "# Quarterly notes\n\nRevenue is **42** units.\n",
		"sales.csv":          "Region,Sales\nNorth,42\nSouth,21\n",
		"reports/draft.md":   "# Draft report\n\nThis is a nested file.\n",
		"reports/brief.docx": officePackage(t, map[string]string{"word/document.xml": `<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Quarterly office brief</w:t></w:r></w:p></w:body></w:document>`}),
		"summary.html":       "<!doctype html><html lang=\"en\"><title>Summary</title><h1>Quarterly chart</h1><p>North: 42</p></html>",
	} {
		file := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func browserRoot(t *testing.T, path string) *confined.Root {
	t.Helper()
	root, err := confined.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	return root
}

func TestBrowserFixture(t *testing.T) {
	workspaceDir := t.TempDir()
	browserFiles(t, workspaceDir)
	workspace := browserRoot(t, workspaceDir)
	sessionsRoot := browserRoot(t, t.TempDir())
	sessions, err := acp.NewSessionStore(sessionsRoot)
	if err != nil {
		t.Fatal(err)
	}
	sockDir := shortSockDir(t, "loft-browser-")
	agentSocket := filepath.Join(sockDir, "loft.sock")
	reviewerSocket := filepath.Join(sockDir, "reviewer.sock")
	agent := startBrowserAgent(t, agentSocket, workspaceDir)
	startBrowserAgent(t, reviewerSocket, workspaceDir)
	termSocket := filepath.Join(sockDir, "term.sock")
	startFakeTerminal(t, termSocket)
	vnc := newFakeVNC(t)
	cua := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"status":"ok"}`)
	}))
	t.Cleanup(cua.Close)
	control := &loftd.Control{}
	mgr, err := acp.NewManager(t.Context(), acp.Config{
		Agents: []setup.RuntimeAgent{
			{Name: "loft", Label: "Loft", SignIn: "gateway", Socket: agentSocket},
			{Name: "reviewer", Label: "Reviewer", SignIn: "gateway", Socket: reviewerSocket},
		},
		DefaultAgent: "loft", WorkspaceDir: workspaceDir, Sessions: sessions,
		Clock: clock.Real{}, OnInput: control.Input,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = mgr.Close() })
	key, err := secret.Generate(32)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := loftd.New(loftd.Config{
		Tenant:  alice,
		Account: loftd.Account{Tenant: alice, Email: "alice@corp.test", Name: "Alice", Role: "user", Slot: 0},
		Key:     key, Cua: cua.URL, Workspace: workspace, ACP: mgr,
		Terminal:    &pty.Terminal{Socket: termSocket, OnInput: control.Input, Clock: clock.Real{}},
		WorkspaceUI: os.DirFS(browsertest.Dist(t, "workspace")),
		Viewer:      os.DirFS(browsertest.Dist(t, "desktop")),
		Desktop:     &loftd.Desktop{Socket: vnc.ln.Addr().String(), Control: control, Clock: clock.Real{}},
		Routines:    loftd.NewRoutineStore(sessionsRoot),
		Connectors:  []loftd.Connector{{Name: "calendar"}},
		Disk:        fixedDisk{}, Client: httpx.Client(2 * time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := srv.Handler()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /__fixture/complete", func(w http.ResponseWriter, r *http.Request) {
		select {
		case agent.resume <- struct{}{}:
			w.WriteHeader(http.StatusNoContent)
		case <-r.Context().Done():
		}
	})
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("X-Loftbox-Tenant", string(alice))
		key.SetHeader(r.Header, "X-Loftbox-Key", "")
		handler.ServeHTTP(w, r)
	}))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	browsertest.Serve(t, browsertest.Fixture{URL: server.URL})
}
