package portal

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/tenant"
)

type adminTenant struct {
	Tenant
	VM        VMView  `json:"vm"`
	SpentUSD  float64 `json:"spentUsd"`
	BudgetUSD float64 `json:"budgetUsd"`
	KeyActive bool    `json:"keyActive"`
}

func (s *Server) adminTenants(w http.ResponseWriter, r *http.Request, _ Session) {
	tenants, err := s.store.tenants(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "list failed")
		return
	}
	keys, err := s.gateway.keys(r.Context())
	if err != nil {
		s.log.Warn("gateway keys", "err", err)
	}
	out := make([]adminTenant, 0, len(tenants))
	for _, t := range tenants {
		k, ok := keys[t.ID]
		out = append(out, adminTenant{Tenant: t, VM: s.mgr.view(t.ID), SpentUSD: k.SpentUSD, BudgetUSD: k.BudgetUSD, KeyActive: ok && !k.Disabled})
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func pathTenant(w http.ResponseWriter, r *http.Request) (tenant.ID, bool) {
	id, err := tenant.Parse(r.PathValue("tenant"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return "", false
	}
	return id, true
}

func (s *Server) adminTenantAction(w http.ResponseWriter, r *http.Request, sess Session) {
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	if _, err := s.store.tenant(r.Context(), id); errors.Is(err, errNotFound) {
		httpx.Error(w, http.StatusNotFound, "no such tenant")
		return
	}
	var err error
	switch r.PathValue("action") {
	case "suspend":
		err = s.suspend(r, id, true)
	case "resume":
		err = s.suspend(r, id, false)
	case "stop":
		err = s.mgr.stop(r.Context(), id, "admin stop by "+string(sess.Tenant))
	default:
		httpx.Error(w, http.StatusNotFound, "unknown action")
		return
	}
	if err != nil {
		s.log.Error("admin action", "action", r.PathValue("action"), "tenant", id, "err", err)
		httpx.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, s.mgr.view(id))
}

func (s *Server) suspend(r *http.Request, id tenant.ID, suspended bool) error {
	ctx := r.Context()
	if err := s.store.setSuspended(ctx, id, suspended); err != nil {
		return err
	}
	if suspended {
		if err := s.mgr.stop(ctx, id, "suspended"); err != nil {
			return err
		}
	}
	if err := s.gateway.setDisabled(ctx, id, suspended); err != nil {
		return err
	}
	kind := "resumed"
	if suspended {
		kind = "suspended"
	}
	s.mgr.record(ctx, id, kind, "")
	return nil
}

func (s *Server) adminDeleteTenant(w http.ResponseWriter, r *http.Request, _ Session) {
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if err := s.store.setSuspended(ctx, id, true); errors.Is(err, errNotFound) {
		httpx.Error(w, http.StatusNotFound, "no such tenant")
		return
	}
	steps := []func() error{
		func() error { return s.mgr.stop(ctx, id, "deleted") },
		func() error { return s.gateway.deleteKey(ctx, id) },
		func() error { return s.mgr.layout.removeTenant(id) },
		func() error { return s.store.deleteTenant(ctx, id) },
	}
	for _, step := range steps {
		if err := step(); err != nil {
			s.log.Error("delete tenant", "tenant", id, "err", err)
			httpx.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	s.mgr.record(ctx, id, "deleted", "")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) adminEvents(w http.ResponseWriter, r *http.Request, _ Session) {
	events, err := s.store.events(r.Context(), 500)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "list failed")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, events)
}

func (s *Server) adminEgressAudit(w http.ResponseWriter, r *http.Request, _ Session) {
	limit := 200
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 || n > 5000 {
			httpx.Error(w, http.StatusBadRequest, "limit must be 1-5000")
			return
		}
		limit = n
	}
	lines, err := tail(s.cfg.EgressAudit, limit)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		httpx.Error(w, http.StatusInternalServerError, "audit unavailable")
		return
	}
	out := make([]json.RawMessage, 0, len(lines))
	for i := len(lines) - 1; i >= 0; i-- {
		if json.Valid(lines[i]) {
			out = append(out, lines[i])
		}
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func tail(path string, n int) ([][]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	const window = 4 << 20
	start := max(0, info.Size()-window)
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	var lines [][]byte
	first := start > 0
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		lines = append(lines, bytes.Clone(sc.Bytes()))
		if len(lines) > n {
			lines = lines[1:]
		}
	}
	return lines, sc.Err()
}

var gatewayAdminPaths = map[string][]string{
	"models":   {http.MethodGet},
	"defaults": {http.MethodGet, http.MethodPut},
	"egress":   {http.MethodGet, http.MethodPut},
	"requests": {http.MethodGet},
	"keys":     {http.MethodGet},
}

func (s *Server) adminGateway(w http.ResponseWriter, r *http.Request, _ Session) {
	path := r.PathValue("path")
	head, rest, _ := strings.Cut(path, "/")
	methods := gatewayAdminPaths[head]
	switch {
	case head == "prices" && rest != "" && !strings.Contains(rest, "/") && (r.Method == http.MethodPut || r.Method == http.MethodDelete):
	case head == "keys" && rest != "" && !strings.Contains(rest, "/") && (r.Method == http.MethodGet || r.Method == http.MethodPatch):
		if _, err := tenant.Parse(rest); err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case rest == "" && containsMethod(methods, r.Method):
	default:
		httpx.Error(w, http.StatusNotFound, "not an admin gateway path")
		return
	}
	s.gateway.proxy(w, r, "/control/"+path)
}

func containsMethod(methods []string, m string) bool {
	for _, x := range methods {
		if x == m {
			return true
		}
	}
	return false
}
