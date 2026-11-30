package portal

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

type adminSessionView struct {
	VM        VMView                    `json:"vm"`
	Inventory *sessionarchive.Inventory `json:"inventory,omitempty"`
	Backups   []SessionBackup           `json:"backups"`
}

func (s *Server) sessionTenant(w http.ResponseWriter, r *http.Request) (tenant.ID, bool) {
	id, ok := pathTenant(w, r)
	if !ok {
		return "", false
	}
	if _, err := s.store.tenant(r.Context(), id); err != nil {
		if errors.Is(err, errNotFound) {
			httpx.Error(w, http.StatusNotFound, "no such tenant")
		} else {
			httpx.Error(w, http.StatusInternalServerError, "tenant unavailable")
		}
		return "", false
	}
	return id, true
}

func validInventory(inv sessionarchive.Inventory) bool {
	for _, session := range inv.Sessions {
		if !validateSessionMetadata(session) {
			return false
		}
	}
	for _, agent := range inv.Agents {
		if !validCoverage(agent) {
			return false
		}
	}
	return true
}

func (s *Server) adminSessionInventory(w http.ResponseWriter, r *http.Request, _ Session) {
	id, ok := s.sessionTenant(w, r)
	if !ok {
		return
	}
	backups, err := s.mgr.layout.listSessionBackups(id)
	if err != nil {
		s.log.Warn("list session backups", "tenant", id, "err", err)
		httpx.Error(w, http.StatusInternalServerError, "session backups unavailable")
		return
	}
	view := adminSessionView{VM: s.mgr.view(id), Backups: backups}
	if view.VM.State == Running {
		if inv, err := s.mgr.sessionInventory(r.Context(), id); err == nil && validInventory(inv) {
			view.Inventory = &inv
		}
	}
	httpx.WriteJSON(w, http.StatusOK, view)
}

func (s *Server) adminSessionBackup(w http.ResponseWriter, r *http.Request, sess Session) {
	id, ok := s.sessionTenant(w, r)
	if !ok {
		return
	}
	v, running := s.mgr.runningVM(id)
	if !running {
		httpx.Error(w, http.StatusConflict, "workspace is not running; use an existing backup")
		return
	}
	backup, err := s.mgr.captureSessionBackup(r.Context(), id, v, true, false)
	if err != nil {
		s.log.Warn("session backup failed", "tenant", id, "err", err)
		s.mgr.record(r.Context(), id, "session-backup-failed", "requested by "+string(sess.Tenant))
		httpx.Error(w, http.StatusBadGateway, "session backup failed; previous backups kept")
		return
	}
	s.mgr.record(r.Context(), id, "session-backup", backup.ID+" requested by "+string(sess.Tenant))
	httpx.WriteJSON(w, http.StatusOK, backup)
}

func (s *Server) adminSessionCancel(w http.ResponseWriter, r *http.Request, sess Session) {
	id, ok := s.sessionTenant(w, r)
	if !ok {
		return
	}
	task := r.PathValue("id")
	if !sessionarchive.ValidSessionID(task) {
		httpx.Error(w, http.StatusBadRequest, "invalid task id")
		return
	}
	if err := s.mgr.cancelSession(r.Context(), id, task); err != nil {
		if errors.Is(err, errWorkspaceNotRunning) || errors.Is(err, errTaskNotRunning) {
			httpx.Error(w, http.StatusConflict, "task is no longer running")
		} else {
			httpx.Error(w, http.StatusBadGateway, "could not stop task")
		}
		s.mgr.record(r.Context(), id, "session-cancel-failed", task+" requested by "+string(sess.Tenant))
		return
	}
	s.mgr.record(r.Context(), id, "session-cancel-requested", task+" requested by "+string(sess.Tenant))
	w.WriteHeader(http.StatusNoContent)
}

type backupDownload struct {
	owner     tenant.ID
	backupID  string
	adminHash string
	expires   time.Time
}

func (s *Server) adminSessionBackupLink(w http.ResponseWriter, r *http.Request, _ Session) {
	id, ok := s.sessionTenant(w, r)
	if !ok {
		return
	}
	backupID := r.PathValue("id")
	if !backupIDPattern.MatchString(backupID) {
		httpx.Error(w, http.StatusBadRequest, "invalid backup id")
		return
	}
	if info, err := os.Stat(s.mgr.layout.sessionBackupPath(id, backupID)); err != nil || !info.Mode().IsRegular() {
		httpx.Error(w, http.StatusNotFound, "backup not found")
		return
	}
	sess, adminHash, ok := s.session(r, portalCookie, kindPortal)
	if !ok || sess.Role != RoleAdmin {
		httpx.Error(w, http.StatusForbidden, "admin only")
		return
	}
	code, err := newToken(rand.Reader)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "download unavailable")
		return
	}
	now := s.clock.Now()
	s.backupDownloadMu.Lock()
	for key, grant := range s.backupDownloads {
		if !now.Before(grant.expires) {
			delete(s.backupDownloads, key)
		}
	}
	if len(s.backupDownloads) >= maxPendingSize {
		s.backupDownloadMu.Unlock()
		httpx.Error(w, http.StatusTooManyRequests, "too many pending downloads")
		return
	}
	s.backupDownloads[hashToken(code)] = backupDownload{owner: id, backupID: backupID, adminHash: adminHash, expires: now.Add(enterCodeTTL)}
	s.backupDownloadMu.Unlock()
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"url": s.cfg.WorkspaceURL + "/_loftbox/session-backup?code=" + url.QueryEscape(code)})
}

func (s *Server) downloadSessionBackup(w http.ResponseWriter, r *http.Request) {
	key := hashToken(r.URL.Query().Get("code"))
	s.backupDownloadMu.Lock()
	grant, ok := s.backupDownloads[key]
	delete(s.backupDownloads, key)
	s.backupDownloadMu.Unlock()
	if !ok || !s.clock.Now().Before(grant.expires) {
		httpx.Error(w, http.StatusForbidden, "download link expired or already used")
		return
	}
	sess, err := s.store.session(r.Context(), grant.adminHash, kindPortal, s.clock.Now())
	if err != nil || sess.Role != RoleAdmin {
		httpx.Error(w, http.StatusForbidden, "admin session expired")
		return
	}
	path := s.mgr.layout.sessionBackupPath(grant.owner, grant.backupID)
	manifest, err := verifySessionArchive(r.Context(), path, grant.owner, int64(s.cfg.StateMiB)<<20)
	if err != nil || manifestID(manifest) != grant.backupID {
		httpx.Error(w, http.StatusConflict, "backup could not be verified")
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "backup not found")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "backup unavailable")
		return
	}
	filename := fmt.Sprintf("loftbox-%s-%s.zip", grant.owner, grant.backupID[:12])
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	s.mgr.record(r.Context(), grant.owner, "session-backup-download", grant.backupID+" by "+string(sess.Tenant))
	if _, err := io.Copy(w, f); err != nil {
		s.log.Warn("session backup download interrupted", "tenant", grant.owner, "backup", grant.backupID)
	}
}
