package loftd

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

const (
	workspaceCSP     = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
	workspaceAssetCC = "public, max-age=31536000, immutable"
	workspaceAppCC   = "no-store"
)

func regularFile(fsys fs.FS, name string) bool {
	info, err := fs.Stat(fsys, name)
	return err == nil && info.Mode().IsRegular()
}

func htmlRequest(r *http.Request) bool {
	return (r.Method == http.MethodGet || r.Method == http.MethodHead) && strings.Contains(r.Header.Get("Accept"), "text/html")
}

func (s *Server) workspaceApp() http.Handler {
	ui := s.cfg.WorkspaceUI
	files := http.FileServerFS(ui)
	index := func(w http.ResponseWriter, r *http.Request) {
		data, err := fs.ReadFile(ui, "index.html")
		if err != nil {
			http.Error(w, "workspace app not built", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", workspaceAppCC)
		w.Header().Set("Content-Security-Policy", workspaceCSP)
		_, _ = w.Write(data)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		asset := name == "assets" || strings.HasPrefix(name, "assets/")
		switch {
		case name == "" || name == "index.html":
			index(w, r)
		case asset:
			if !regularFile(ui, name) {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Cache-Control", workspaceAssetCC)
			files.ServeHTTP(w, r)
		case regularFile(ui, name):
			w.Header().Set("Cache-Control", workspaceAppCC)
			if strings.HasSuffix(name, ".html") {
				w.Header().Set("Content-Security-Policy", workspaceCSP)
			}
			files.ServeHTTP(w, r)
		case htmlRequest(r):
			index(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}
