package loftd

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/pty"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

const maxUpload = 1 << 30

type Disk interface {
	Usage() (used, total uint64, err error)
}

type Account struct {
	Tenant tenant.ID `json:"tenant"`
	Email  string    `json:"email"`
	Name   string    `json:"name"`
	Role   string    `json:"role"`
	Portal string    `json:"portal"`
	Slot   int       `json:"slot"`
}

type Connector struct {
	Name     string `json:"name"`
	LoginURL string `json:"loginUrl,omitempty"`
}

type Config struct {
	Routines    *RoutineStore
	Connectors  []Connector
	Tenant      tenant.ID
	Account     Account
	Key         secret.Value
	Cua         string
	Workspace   *confined.Root
	ACP         *acp.Manager
	Terminal    *pty.Terminal
	WorkspaceUI fs.FS
	Desktop     *Desktop
	Viewer      fs.FS
	Disk        Disk
	Client      *http.Client
	Clock       clock.Clock
	Log         *slog.Logger
}

type Server struct {
	cfg Config
}

func New(cfg Config) (*Server, error) {
	if cfg.Clock == nil {
		cfg.Clock = clock.Real{}
	}
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.DiscardHandler)
	}
	if cfg.WorkspaceUI == nil {
		cfg.WorkspaceUI = WorkspaceUI()
	}
	return &Server{cfg: cfg}, nil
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
	if s.cfg.Routines != nil {
		mux.HandleFunc("GET /routines", s.routines)
		mux.HandleFunc("POST /routines", s.routines)
		mux.HandleFunc("PUT /routines/{id}", s.routines)
		mux.HandleFunc("PATCH /routines/{id}", s.routines)
		mux.HandleFunc("DELETE /routines/{id}", s.routines)
	}
	if s.cfg.ACP != nil {
		mux.HandleFunc("GET /acp/ws", s.cfg.ACP.ServeWS)
		mux.HandleFunc("GET /auth/{agent}/terminal", s.cfg.ACP.ServeAuthTerminal)
		mux.HandleFunc("GET "+sessionarchive.ControlPath, s.withSessionControl(s.sessionInventory))
		mux.HandleFunc("POST "+sessionarchive.ControlPath+"/backup", s.withSessionControl(s.sessionBackup))
		mux.HandleFunc("POST "+sessionarchive.ControlPath+"/{id}/cancel", s.withSessionControl(s.sessionCancel))
	}
	if s.cfg.Terminal != nil {
		mux.HandleFunc("GET /terminal/ws", s.cfg.Terminal.ServeWS)
	}
	mux.HandleFunc("GET /desktop/ws", s.cfg.Desktop.ServeWS)
	mux.HandleFunc("POST /desktop/wake", s.wakeDesktop)
	mux.Handle("GET /desktop/", s.desktopApp())
	mux.HandleFunc("GET /files/{path...}", s.getFile)
	mux.HandleFunc("GET /preview/{path...}", s.previewFile)
	mux.HandleFunc("PUT /files/{path...}", s.putFile)
	mux.HandleFunc("DELETE /files/{path...}", s.deleteFile)
	mux.Handle("GET /", s.workspaceApp())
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
	Connectors []Connector       `json:"connectors,omitempty"`
	Ready      bool              `json:"ready"`
	Account    Account           `json:"account"`
	Busy       bool              `json:"busy"`
	LastInput  int64             `json:"lastInput"`
	Agents     []acp.AgentStatus `json:"agents"`
	Desktop    desktopStatus     `json:"desktop"`
	Cua        health            `json:"cua"`
	Disk       diskStatus        `json:"disk"`
}

func probe(ctx context.Context, client *http.Client, rawURL string) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return fmt.Errorf("probe %s: %w", rawURL, err)
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("probe: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("probe %s: status %d", rawURL, resp.StatusCode)
	}
	return nil
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	agents := []acp.AgentStatus{}
	busy := false
	ready := true
	if s.cfg.ACP != nil {
		agents = s.cfg.ACP.Agents()
		busy = s.cfg.ACP.Busy()
		for i := range agents {
			agents[i].ProviderAccount = nil
			if !agents[i].Ready {
				ready = false
			}
		}
	}
	st := statusBody{
		Connectors: s.cfg.Connectors,
		Ready:      ready,
		Account:    s.cfg.Account,
		Busy:       busy,
		Agents:     agents,
		Cua:        healthOf(probe(r.Context(), s.cfg.Client, s.cfg.Cua+"/status")),
		Desktop: desktopStatus{
			Running: s.cfg.Desktop.Running(),
			Control: s.cfg.Desktop.Control.Held(),
		},
	}
	if last := s.cfg.Desktop.Control.LastInput(); !last.IsZero() {
		unix := last.Unix()
		st.LastInput = unix
		st.Desktop.LastInput = unix
	}
	if used, total, err := s.cfg.Disk.Usage(); err != nil {
		s.cfg.Log.Warn("disk usage", "err", err)
	} else {
		st.Disk = diskStatus{UsedBytes: used, TotalBytes: total}
	}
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
	if !info.Mode().IsRegular() {
		httpx.Error(w, http.StatusBadRequest, "not a regular file")
		return
	}
	f, err := s.cfg.Workspace.Open(name)
	if err != nil {
		s.fileError(w, err)
		return
	}
	defer f.Close()
	info, err = f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		httpx.Error(w, http.StatusBadRequest, "not a regular file")
		return
	}
	attachment(w, path.Base(name))
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func (s *Server) ensureParents(name string) error {
	dir := path.Dir(name)
	if dir == "." {
		return nil
	}
	current := ""
	for _, segment := range strings.Split(dir, "/") {
		current = path.Join(current, segment)
		if err := s.cfg.Workspace.Mkdir(current, 0o770); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
	}
	return nil
}

func (s *Server) putFile(w http.ResponseWriter, r *http.Request) {
	name, err := confined.Clean(r.PathValue("path"))
	if err != nil || name == "." {
		httpx.Error(w, http.StatusForbidden, "outside the workspace")
		return
	}
	if err := s.ensureParents(name); err != nil {
		s.fileError(w, err)
		return
	}
	tmp := path.Join(path.Dir(name), ".loftd-upload-"+rand.Text())
	f, err := s.cfg.Workspace.CreateExclusive(tmp, 0o660)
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
	if r.Header.Get("If-None-Match") == "*" {
		err = s.cfg.Workspace.RenameNew(tmp, name)
	} else {
		err = s.cfg.Workspace.Rename(tmp, name)
	}
	if err != nil {
		_ = s.cfg.Workspace.Remove(tmp)
		if errors.Is(err, fs.ErrExist) {
			httpx.Error(w, http.StatusPreconditionFailed, "a file with this name already exists")
			return
		}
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
