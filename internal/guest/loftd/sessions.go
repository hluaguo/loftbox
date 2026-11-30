package loftd

import (
	"errors"
	"net/http"

	"loftbox/internal/guest/acp"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/sessionarchive"
)

func (s *Server) withSessionControl(handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.Key.IsZero() || !sessionarchive.ControlKey(s.cfg.Key).EqualString(r.Header.Get(sessionarchive.ControlHeader)) {
			httpx.Error(w, http.StatusForbidden, "host session control only")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		handler(w, r)
	}
}

func (s *Server) sessionInventory(w http.ResponseWriter, _ *http.Request) {
	inv, err := s.cfg.ACP.Inventory()
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "session inventory unavailable")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, inv)
}

func (s *Server) sessionBackup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/zip")
	w.WriteHeader(http.StatusOK)
	_ = http.NewResponseController(w).Flush()
	if err := s.cfg.ACP.WriteArchive(r.Context(), w, s.cfg.Tenant, r.URL.Query().Get("native") == "1"); err != nil {
		s.cfg.Log.Warn("session backup incomplete", "err", err)
	}
}

func (s *Server) sessionCancel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !sessionarchive.ValidSessionID(id) {
		httpx.Error(w, http.StatusBadRequest, "invalid task id")
		return
	}
	if err := s.cfg.ACP.CancelActive(r.Context(), id); err != nil {
		if errors.Is(err, acp.ErrSessionNotActive) {
			httpx.Error(w, http.StatusConflict, "task is not running")
			return
		}
		httpx.Error(w, http.StatusBadGateway, "task could not be cancelled")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
