package loftd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"

	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

const maxUpload = 1 << 30

type Disk interface {
	Usage() (used, total uint64, err error)
}

type Config struct {
	Tenant    tenant.ID
	Key       secret.Value
	Agent     string
	Cua       string
	Workspace *confined.Root
	Desktop   *Desktop
	Viewer    fs.FS
	Disk      Disk
	Client    *http.Client
	Clock     clock.Clock
	Log       *slog.Logger
}

type Server struct {
	cfg   Config
	agent *httputil.ReverseProxy
}

func New(cfg Config) (*Server, error) {
	target, err := url.Parse(cfg.Agent)
	if err != nil {
		return nil, fmt.Errorf("agent url: %w", err)
	}
	if cfg.Clock == nil {
		cfg.Clock = clock.Real{}
	}
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.DiscardHandler)
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			for name := range pr.Out.Header {
				if strings.HasPrefix(strings.ToLower(name), "x-loftbox-") {
					pr.Out.Header.Del(name)
				}
			}
			pr.Out.Host = target.Host
		},
		Transport:     httpx.Transport(),
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			cfg.Log.Warn("agent proxy", "err", err)
			httpx.Error(w, http.StatusBadGateway, "agent unavailable")
		},
	}
	return &Server{cfg: cfg, agent: proxy}, nil
}

func (s *Server) authorized(r *http.Request) bool {
	if r.Header.Get("X-Loftbox-Tenant") != string(s.cfg.Tenant) {
		return false
	}
	return s.cfg.Key.EqualString(r.Header.Get("X-Loftbox-Key"))
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", s.status)
	mux.HandleFunc("GET /desktop/ws", s.cfg.Desktop.ServeWS)
	mux.Handle("GET /desktop/", http.StripPrefix("/desktop/", http.FileServerFS(s.cfg.Viewer)))
	mux.HandleFunc("GET /files/{path...}", s.getFile)
	mux.HandleFunc("PUT /files/{path...}", s.putFile)
	mux.HandleFunc("DELETE /files/{path...}", s.deleteFile)
	mux.Handle("/", s.agent)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.authorized(r) {
			httpx.Error(w, http.StatusUnauthorized, "missing or wrong workspace credentials")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

type health struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

func healthOf(err error) health {
	if err != nil {
		return health{Error: err.Error()}
	}
	return health{OK: true}
}

type desktopStatus struct {
	Running   bool  `json:"running"`
	Control   bool  `json:"control"`
	LastInput int64 `json:"lastInput"`
}

type diskStatus struct {
	UsedBytes  uint64 `json:"usedBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

type statusBody struct {
	Ready   bool          `json:"ready"`
	Busy    bool          `json:"busy"`
	Agent   health        `json:"agent"`
	Desktop desktopStatus `json:"desktop"`
	Cua     health        `json:"cua"`
	Disk    diskStatus    `json:"disk"`
}

func (s *Server) probe(ctx context.Context, rawURL string, v any) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return fmt.Errorf("probe %s: %w", rawURL, err)
	}
	resp, err := s.cfg.Client.Do(req)
	if err != nil {
		return fmt.Errorf("probe: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("probe %s: status %d", rawURL, resp.StatusCode)
	}
	if v == nil {
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(v); err != nil {
		return fmt.Errorf("probe %s: %w", rawURL, err)
	}
	return nil
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	var busy struct {
		Busy bool `json:"busy"`
	}
	st := statusBody{
		Agent: healthOf(s.probe(r.Context(), s.cfg.Agent+"/healthz", nil)),
		Cua:   healthOf(s.probe(r.Context(), s.cfg.Cua+"/status", nil)),
		Desktop: desktopStatus{
			Running: s.cfg.Desktop.Running(r.Context()),
			Control: s.cfg.Desktop.Control.Held(),
		},
	}
	if last := s.cfg.Desktop.Control.LastInput(); !last.IsZero() {
		st.Desktop.LastInput = last.Unix()
	}
	if st.Agent.OK {
		if err := s.probe(r.Context(), s.cfg.Agent+"/busy", &busy); err != nil {
			s.cfg.Log.Warn("agent busy probe", "err", err)
		}
		st.Busy = busy.Busy
	}
	if used, total, err := s.cfg.Disk.Usage(); err != nil {
		s.cfg.Log.Warn("disk usage", "err", err)
	} else {
		st.Disk = diskStatus{UsedBytes: used, TotalBytes: total}
	}
	st.Ready = st.Agent.OK
	httpx.WriteJSON(w, http.StatusOK, st)
}

type entry struct {
	Name  string    `json:"name"`
	Dir   bool      `json:"dir"`
	Size  int64     `json:"size"`
	MTime time.Time `json:"mtime"`
}

func attachment(w http.ResponseWriter, name string) {
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Cache-Control", "no-store")
}

func (s *Server) fileError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, confined.ErrEscape), errors.Is(err, fs.ErrPermission):
		httpx.Error(w, http.StatusForbidden, "outside the workspace")
	case errors.Is(err, fs.ErrNotExist):
		httpx.Error(w, http.StatusNotFound, "not found")
	default:
		s.cfg.Log.Warn("file operation", "err", err)
		httpx.Error(w, http.StatusBadRequest, "file operation failed")
	}
}

func (s *Server) getFile(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("path")
	info, err := s.cfg.Workspace.Stat(name)
	if err != nil {
		s.fileError(w, err)
		return
	}
	if info.IsDir() {
		list, err := s.cfg.Workspace.ReadDir(name)
		if err != nil {
			s.fileError(w, err)
			return
		}
		out := make([]entry, 0, len(list))
		for _, e := range list {
			out = append(out, entry{Name: e.Name, Dir: e.IsDir(), Size: e.Size, MTime: e.ModTime.UTC()})
		}
		attachment(w, "listing.json")
		httpx.WriteJSON(w, http.StatusOK, out)
		return
	}
	f, err := s.cfg.Workspace.Open(name)
	if err != nil {
		s.fileError(w, err)
		return
	}
	defer f.Close()
	attachment(w, path.Base(name))
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func (s *Server) putFile(w http.ResponseWriter, r *http.Request) {
	name, err := confined.Clean(r.PathValue("path"))
	if err != nil || name == "." {
		httpx.Error(w, http.StatusForbidden, "outside the workspace")
		return
	}
	tmp := path.Join(path.Dir(name), ".loftd-upload-"+path.Base(name))
	f, err := s.cfg.Workspace.Create(tmp, 0o660)
	if err != nil {
		s.fileError(w, err)
		return
	}
	n, err := io.Copy(f, http.MaxBytesReader(w, r.Body, maxUpload))
	cerr := f.Close()
	if err != nil || cerr != nil {
		_ = s.cfg.Workspace.Remove(tmp)
		httpx.Error(w, http.StatusRequestEntityTooLarge, "upload failed or too large")
		return
	}
	if err := s.cfg.Workspace.Rename(tmp, name); err != nil {
		_ = s.cfg.Workspace.Remove(tmp)
		s.fileError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, entry{Name: name, Size: n, MTime: s.cfg.Clock.Now().UTC()})
}

func (s *Server) deleteFile(w http.ResponseWriter, r *http.Request) {
	if err := s.cfg.Workspace.Remove(r.PathValue("path")); err != nil {
		s.fileError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
