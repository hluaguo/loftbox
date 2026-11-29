package loftd_test

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

const workspaceIndex = "<!doctype html><html><body>loftbox app</body></html>"

func newSPAEnv(t *testing.T) *env {
	t.Helper()
	ui := fstest.MapFS{
		"index.html":              {Data: []byte(workspaceIndex)},
		"assets/index-abc123.js":  {Data: []byte("console.log('app')")},
		"assets/index-abc123.css": {Data: []byte("body{margin:0}")},
		"stub-desktop.html":       {Data: []byte("<html>desktop stub</html>")},
	}
	e := newEnvWithUI(t, ui)
	if err := os.WriteFile(filepath.Join(e.ws, "note.txt"), []byte("workspace file"), 0o640); err != nil {
		t.Fatal(err)
	}
	return e
}

func TestWorkspaceAppStaticServing(t *testing.T) {
	e := newSPAEnv(t)
	html := http.Header{"Accept": {"text/html,application/xhtml+xml"}}
	any := http.Header{"Accept": {"*/*"}}
	cases := []struct {
		name        string
		path        string
		hdr         http.Header
		status      int
		contains    string
		absent      string
		contentType string
		cache       string
		csp         bool
		app         bool
	}{
		{
			name: "index", path: "/", hdr: html, status: http.StatusOK,
			contains: workspaceIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "index by name", path: "/index.html", hdr: any, status: http.StatusOK,
			contains: workspaceIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "hashed script", path: "/assets/index-abc123.js", hdr: any, status: http.StatusOK,
			contains: "console.log('app')", contentType: "javascript", cache: "public, max-age=31536000, immutable", app: true,
		},
		{
			name: "hashed style", path: "/assets/index-abc123.css", hdr: any, status: http.StatusOK,
			contains: "body{margin:0}", contentType: "text/css", cache: "public, max-age=31536000, immutable", app: true,
		},
		{
			name: "static html", path: "/stub-desktop.html", hdr: any, status: http.StatusOK,
			contains: "<html>desktop stub</html>", contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "spa fallback", path: "/sessions/t_abcdef/deep/route", hdr: html, status: http.StatusOK,
			contains: workspaceIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "missing asset", path: "/assets/missing-xyz.js", hdr: any, status: http.StatusNotFound,
			absent: workspaceIndex, app: true,
		},
		{
			name: "assets directory", path: "/assets/", hdr: html, status: http.StatusNotFound,
			absent: workspaceIndex, app: true,
		},
		{
			name: "non html request", path: "/sessions/one", hdr: any, status: http.StatusNotFound,
			absent: workspaceIndex, app: true,
		},
		{
			name: "status is not shadowed", path: "/status", hdr: html, status: http.StatusOK,
			contains: `"ready":`, contentType: "application/json",
		},
		{
			name: "files are not shadowed", path: "/files/note.txt", hdr: html, status: http.StatusOK,
			contains: "workspace file", contentType: "application/octet-stream", cache: "no-store",
		},
		{
			name: "desktop is not shadowed", path: "/desktop/", hdr: html, status: http.StatusOK,
			contains: "novnc",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, body := e.reqWith(t, http.MethodGet, tc.path, "", tc.hdr, true)
			if resp.StatusCode != tc.status {
				t.Fatalf("%s: status %d, want %d (%q)", tc.path, resp.StatusCode, tc.status, body)
			}
			if tc.contains != "" && !strings.Contains(body, tc.contains) {
				t.Fatalf("%s: body %q does not contain %q", tc.path, body, tc.contains)
			}
			if tc.absent != "" && strings.Contains(body, tc.absent) {
				t.Fatalf("%s: body %q must not contain the app shell", tc.path, body)
			}
			if tc.contentType != "" && !strings.Contains(resp.Header.Get("Content-Type"), tc.contentType) {
				t.Fatalf("%s: content type %q, want %q", tc.path, resp.Header.Get("Content-Type"), tc.contentType)
			}
			if cache := resp.Header.Get("Cache-Control"); tc.cache != "" && cache != tc.cache {
				t.Fatalf("%s: cache control %q, want %q", tc.path, cache, tc.cache)
			}
			if tc.csp && !strings.Contains(resp.Header.Get("Content-Security-Policy"), "default-src 'self'") {
				t.Fatalf("%s: csp %q", tc.path, resp.Header.Get("Content-Security-Policy"))
			}
			if tc.contains == workspaceIndex && resp.Header.Get("Referrer-Policy") != "same-origin" {
				t.Fatalf("%s: workspace forms need a same-origin referrer policy", tc.path)
			}
			if tc.app {
				if resp.Header.Get("X-Content-Type-Options") != "nosniff" {
					t.Fatalf("%s: missing nosniff", tc.path)
				}
				if resp.Header.Get("Referrer-Policy") == "" {
					t.Fatalf("%s: missing referrer policy", tc.path)
				}
			}
		})
	}
}

func TestWorkspaceDesktopRedirect(t *testing.T) {
	e := newSPAEnv(t)
	client := *e.srv.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	get := func(path string) (*http.Response, string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, e.srv.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Accept", "text/html")
		req.Header.Set("X-Loftbox-Tenant", string(alice))
		req.Header.Set("X-Loftbox-Key", e.key)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return resp, string(data)
	}
	for _, tc := range []struct{ path, location string }{
		{"/desktop", "/desktop/"},
		{"/desktop?control=1", "/desktop/?control=1"},
	} {
		resp, body := get(tc.path)
		if resp.StatusCode != http.StatusTemporaryRedirect {
			t.Fatalf("%s: status %d, want 307", tc.path, resp.StatusCode)
		}
		if got := resp.Header.Get("Location"); got != tc.location {
			t.Fatalf("%s: location %q, want %q", tc.path, got, tc.location)
		}
		if strings.Contains(body, workspaceIndex) {
			t.Fatalf("%s: redirect carried the app shell", tc.path)
		}
	}
	for _, p := range []string{"/desktop/", "/desktop/ws?control=1"} {
		if _, body := get(p); strings.Contains(body, workspaceIndex) {
			t.Fatalf("%s: served the app shell", p)
		}
	}
}

func TestWorkspaceAppRequiresCredentials(t *testing.T) {
	e := newSPAEnv(t)
	html := http.Header{"Accept": {"text/html"}}
	for _, p := range []string{"/", "/index.html", "/assets/index-abc123.js", "/assets/missing-xyz.js", "/sessions/one"} {
		resp, body := e.reqWith(t, http.MethodGet, p, "", html, false)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s without credentials: %d %q", p, resp.StatusCode, body)
		}
		if strings.Contains(body, workspaceIndex) {
			t.Errorf("%s without credentials served the app shell", p)
		}
	}
}

const viewerIndex = "<!doctype html><html><body>desktop viewer</body></html>"

func newViewerEnv(t *testing.T) *env {
	t.Helper()
	return newEnvWithViewer(t, fstest.MapFS{
		"index.html":              {Data: []byte(viewerIndex)},
		"assets/index-def456.js":  {Data: []byte("console.log('viewer')")},
		"assets/index-def456.css": {Data: []byte("body{margin:0}")},
		"splash.html":             {Data: []byte("<html>splash</html>")},
	})
}

func TestDesktopViewerStaticServing(t *testing.T) {
	e := newViewerEnv(t)
	html := http.Header{"Accept": {"text/html,application/xhtml+xml"}}
	any := http.Header{"Accept": {"*/*"}}
	cases := []struct {
		name        string
		path        string
		hdr         http.Header
		status      int
		contains    string
		absent      string
		contentType string
		cache       string
		csp         bool
		app         bool
	}{
		{
			name: "index", path: "/desktop/", hdr: html, status: http.StatusOK,
			contains: viewerIndex, absent: workspaceIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "index by name", path: "/desktop/index.html", hdr: any, status: http.StatusOK,
			contains: viewerIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "hashed script", path: "/desktop/assets/index-def456.js", hdr: any, status: http.StatusOK,
			contains: "console.log('viewer')", contentType: "javascript", cache: "public, max-age=31536000, immutable", app: true,
		},
		{
			name: "hashed style", path: "/desktop/assets/index-def456.css", hdr: any, status: http.StatusOK,
			contains: "body{margin:0}", contentType: "text/css", cache: "public, max-age=31536000, immutable", app: true,
		},
		{
			name: "static html", path: "/desktop/splash.html", hdr: any, status: http.StatusOK,
			contains: "<html>splash</html>", contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "in app path", path: "/desktop/desk/session/one", hdr: html, status: http.StatusOK,
			contains: viewerIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "missing asset", path: "/desktop/assets/missing-xyz.js", hdr: html, status: http.StatusNotFound,
			absent: viewerIndex, app: true,
		},
		{
			name: "missing file", path: "/desktop/missing.html", hdr: any, status: http.StatusNotFound,
			absent: viewerIndex, app: true,
		},
		{
			name: "workspace app is not the viewer", path: "/", hdr: html, status: http.StatusOK,
			contains: "loftbox workspace", absent: viewerIndex, contentType: "text/html", cache: "no-store", csp: true, app: true,
		},
		{
			name: "viewer asset is not on the workspace", path: "/assets/index-def456.js", hdr: any, status: http.StatusNotFound,
			absent: viewerIndex, app: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, body := e.reqWith(t, http.MethodGet, tc.path, "", tc.hdr, true)
			if resp.StatusCode != tc.status {
				t.Fatalf("%s: status %d, want %d (%q)", tc.path, resp.StatusCode, tc.status, body)
			}
			if tc.contains != "" && !strings.Contains(body, tc.contains) {
				t.Fatalf("%s: body %q does not contain %q", tc.path, body, tc.contains)
			}
			if tc.absent != "" && strings.Contains(body, tc.absent) {
				t.Fatalf("%s: body %q must not contain %q", tc.path, body, tc.absent)
			}
			if tc.contentType != "" && !strings.Contains(resp.Header.Get("Content-Type"), tc.contentType) {
				t.Fatalf("%s: content type %q, want %q", tc.path, resp.Header.Get("Content-Type"), tc.contentType)
			}
			if cache := resp.Header.Get("Cache-Control"); tc.cache != "" && cache != tc.cache {
				t.Fatalf("%s: cache control %q, want %q", tc.path, cache, tc.cache)
			}
			if tc.csp {
				policy := resp.Header.Get("Content-Security-Policy")
				if !strings.Contains(policy, "default-src 'self'") {
					t.Fatalf("%s: csp %q", tc.path, policy)
				}
				frame := "frame-ancestors 'self'"
				if strings.HasPrefix(tc.path, "/desktop/") && !strings.Contains(policy, frame) {
					t.Fatalf("%s: csp %q does not allow the workspace to frame the viewer", tc.path, policy)
				}
			}
			if tc.app {
				if resp.Header.Get("X-Content-Type-Options") != "nosniff" {
					t.Fatalf("%s: missing nosniff", tc.path)
				}
				if resp.Header.Get("Referrer-Policy") == "" {
					t.Fatalf("%s: missing referrer policy", tc.path)
				}
			}
		})
	}
}

func TestDesktopViewerRequiresCredentials(t *testing.T) {
	e := newViewerEnv(t)
	html := http.Header{"Accept": {"text/html"}}
	for _, p := range []string{"/desktop/", "/desktop/assets/index-def456.js", "/desktop/splash.html", "/desktop/desk/one"} {
		resp, body := e.reqWith(t, http.MethodGet, p, "", html, false)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s without credentials: %d %q", p, resp.StatusCode, body)
		}
		if strings.Contains(body, viewerIndex) {
			t.Errorf("%s without credentials served the viewer", p)
		}
	}
}
