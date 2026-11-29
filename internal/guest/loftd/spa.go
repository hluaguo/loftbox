package loftd

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

const (
	appCSP     = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
	viewerCSP  = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"
	assetCC    = "public, max-age=31536000, immutable"
	appCC      = "no-store"
	assetsPath = "assets"
)

func regularFile(fsys fs.FS, name string) bool {
	info, err := fs.Stat(fsys, name)
	return err == nil && info.Mode().IsRegular()
}

func htmlRequest(r *http.Request) bool {
	return (r.Method == http.MethodGet || r.Method == http.MethodHead) && strings.Contains(r.Header.Get("Accept"), "text/html")
}

func appHandler(fsys fs.FS, csp, missing string) http.Handler {
	files := http.FileServerFS(fsys)
	index := func(w http.ResponseWriter, r *http.Request) {
		data, err := fs.ReadFile(fsys, "index.html")
		if err != nil {
			http.Error(w, missing, http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", appCC)
		w.Header().Set("Content-Security-Policy", csp)
		if csp == appCSP {
			w.Header().Set("Referrer-Policy", "same-origin")
		}
		_, _ = w.Write(data)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		asset := name == assetsPath || strings.HasPrefix(name, assetsPath+"/")
		switch {
		case name == "" || name == "index.html":
			index(w, r)
		case asset:
			if !regularFile(fsys, name) {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Cache-Control", assetCC)
			files.ServeHTTP(w, r)
		case regularFile(fsys, name):
			w.Header().Set("Cache-Control", appCC)
			if strings.HasSuffix(name, ".html") {
				w.Header().Set("Content-Security-Policy", csp)
			}
			files.ServeHTTP(w, r)
		case htmlRequest(r):
			index(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

func (s *Server) workspaceApp() http.Handler {
	return appHandler(s.cfg.WorkspaceUI, appCSP, "workspace app not built")
}

func (s *Server) desktopApp() http.Handler {
	return http.StripPrefix("/desktop", appHandler(s.cfg.Viewer, viewerCSP, "desktop viewer not built"))
}
