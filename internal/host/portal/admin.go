package portal

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/tenant"
)

type adminTenant struct {
	Tenant
	VM        VMView   `json:"vm"`
	SpentUSD  *float64 `json:"spentUsd"`
	BudgetUSD *float64 `json:"budgetUsd"`
	KeyActive bool     `json:"keyActive"`
	KeyStatus string   `json:"keyStatus"`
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
		row := adminTenant{Tenant: t, VM: s.mgr.view(t.ID), KeyStatus: "missing"}
		if err != nil {
			row.KeyStatus = "unavailable"
		} else if k, ok := keys[t.ID]; ok {
			row.SpentUSD, row.BudgetUSD = &k.SpentUSD, &k.BudgetUSD
			row.KeyActive = !k.Disabled
			row.KeyStatus = "active"
			if k.Disabled {
				row.KeyStatus = "disabled"
			}
		}
		out = append(out, row)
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
	} else if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "lookup failed")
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
	kind := "resumed"
	if suspended {
		kind = "suspended"
		if err := s.store.setSuspended(ctx, id, true); err != nil {
			return err
		}
		var incomplete []error
		if err := s.gateway.setDisabled(ctx, id, true); err != nil {
			incomplete = append(incomplete, fmt.Errorf("disable gateway key of %s: %w", id, err))
		}
		if err := s.mgr.stop(ctx, id, "suspended"); err != nil {
			incomplete = append(incomplete, fmt.Errorf("stop %s: %w", id, err))
		}
		if err := errors.Join(incomplete...); err != nil {
			s.mgr.record(ctx, id, "suspend_incomplete", err.Error())
			return err
		}
	} else {
		if err := s.gateway.setDisabled(ctx, id, false); err != nil {
			return fmt.Errorf("enable gateway key of %s: %w", id, err)
		}
		if err := s.store.setSuspended(ctx, id, false); err != nil {
			return err
		}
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
	} else if err != nil {
		s.log.Error("suspend before delete", "tenant", id, "err", err)
		httpx.Error(w, http.StatusInternalServerError, "could not suspend tenant before deleting")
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

type adminAgentView struct {
	Name        string          `json:"name"`
	Label       string          `json:"label"`
	SignInHosts []string        `json:"signInHosts,omitempty"`
	Policy      AgentPolicy     `json:"policy"`
	Overrides   []AgentOverride `json:"overrides"`
}

type adminAgentsView struct {
	DefaultAgent string           `json:"defaultAgent"`
	Agents       []adminAgentView `json:"agents"`
}

func (s *Server) agentView(r *http.Request, name string, policies map[string]AgentPolicy) (adminAgentView, error) {
	cfg := s.cfg.Agents[name]
	policy, ok := policies[name]
	if !ok {
		policy = cfg.Policy
	}
	overrides, err := s.store.agentOverrides(r.Context(), name)
	if err != nil {
		return adminAgentView{}, err
	}
	return adminAgentView{
		Name:        name,
		Label:       cfg.Label,
		SignInHosts: cfg.SignInHosts,
		Policy:      policy,
		Overrides:   overrides,
	}, nil
}

func (s *Server) adminAgents(w http.ResponseWriter, r *http.Request, _ Session) {
	policies, err := s.store.agentPolicies(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "agent policies unavailable")
		return
	}
	names := make([]string, 0, len(s.cfg.Agents))
	for name := range s.cfg.Agents {
		names = append(names, name)
	}
	slices.Sort(names)
	out := adminAgentsView{DefaultAgent: s.cfg.DefaultAgent, Agents: make([]adminAgentView, 0, len(names))}
	for _, name := range names {
		view, err := s.agentView(r, name, policies)
		if err != nil {
			httpx.Error(w, http.StatusInternalServerError, "agent overrides unavailable")
			return
		}
		out.Agents = append(out.Agents, view)
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (s *Server) adminPutAgent(w http.ResponseWriter, r *http.Request, _ Session) {
	name := r.PathValue("agent")
	if _, ok := s.cfg.Agents[name]; !ok {
		httpx.Error(w, http.StatusNotFound, "no such agent")
		return
	}
	var p AgentPolicy
	if err := httpx.DecodeJSON(r.Body, &p, 1<<20); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := p.Validate(); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.store.putAgentPolicy(r.Context(), name, p); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	policies, err := s.store.agentPolicies(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "agent policies unavailable")
		return
	}
	view, err := s.agentView(r, name, policies)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "agent overrides unavailable")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, view)
}

type agentOverrideReq struct {
	Enabled *bool      `json:"enabled"`
	SignIn  SignInMode `json:"signIn"`
}

func (s *Server) adminPutAgentOverride(w http.ResponseWriter, r *http.Request, _ Session) {
	name := r.PathValue("agent")
	if _, ok := s.cfg.Agents[name]; !ok {
		httpx.Error(w, http.StatusNotFound, "no such agent")
		return
	}
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	if _, err := s.store.tenant(r.Context(), id); errors.Is(err, errNotFound) {
		httpx.Error(w, http.StatusNotFound, "no such tenant")
		return
	} else if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "lookup failed")
		return
	}
	var req agentOverrideReq
	if err := httpx.DecodeJSON(r.Body, &req, 1<<16); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	o := AgentOverride{Tenant: id, Enabled: req.Enabled, SignIn: req.SignIn}
	if err := o.Validate(); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.store.putAgentOverride(r.Context(), name, o); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	policies, err := s.store.agentPolicies(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "agent policies unavailable")
		return
	}
	view, err := s.agentView(r, name, policies)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "agent overrides unavailable")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, view)
}

func (s *Server) adminDeleteAgentOverride(w http.ResponseWriter, r *http.Request, _ Session) {
	name := r.PathValue("agent")
	if _, ok := s.cfg.Agents[name]; !ok {
		httpx.Error(w, http.StatusNotFound, "no such agent")
		return
	}
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	if err := s.store.deleteAgentOverride(r.Context(), name, id); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "delete failed")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) adminEvents(w http.ResponseWriter, r *http.Request, _ Session) {
	limit := 500
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 || n > 5000 {
			httpx.Error(w, http.StatusBadRequest, "limit must be 1-5000")
			return
		}
		limit = n
	}
	since, _, err := querySince(r)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	id, err := queryTenant(r)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	events, err := s.store.events(r.Context(), id, since, limit)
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
	since, hasSince, err := querySince(r)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	id, err := queryTenant(r)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	lines, err := tail(s.cfg.EgressAudit, limit, func(line []byte) bool {
		return egressMatches(line, id, since, hasSince)
	})
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		httpx.Error(w, http.StatusInternalServerError, "audit unavailable")
		return
	}
	out := make([]json.RawMessage, 0, len(lines))
	for i := len(lines) - 1; i >= 0; i-- {
		out = append(out, lines[i])
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func querySince(r *http.Request) (time.Time, bool, error) {
	raw := r.URL.Query().Get("since")
	if raw == "" {
		return time.Time{}, false, nil
	}
	seconds, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || seconds < 0 || seconds > math.MaxInt64/1000 {
		return time.Time{}, false, fmt.Errorf("since must be unix seconds")
	}
	return time.Unix(seconds, 0).UTC(), true, nil
}

func queryTenant(r *http.Request) (tenant.ID, error) {
	if raw := r.URL.Query().Get("tenant"); raw != "" {
		return tenant.Parse(raw)
	}
	return "", nil
}

func egressMatches(line []byte, id tenant.ID, since time.Time, hasSince bool) bool {
	if id == "" && !hasSince {
		return json.Valid(line)
	}
	var entry struct {
		TS     time.Time       `json:"ts"`
		Tenant json.RawMessage `json:"tenant"`
	}
	if err := json.Unmarshal(line, &entry); err != nil {
		return false
	}
	if hasSince && (entry.TS.IsZero() || entry.TS.Before(since)) {
		return false
	}
	if id == "" {
		return true
	}
	var actual tenant.ID
	return json.Unmarshal(entry.Tenant, &actual) == nil && actual == id
}

func tail(path string, n int, matches func([]byte) bool) ([][]byte, error) {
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
	sc := bufio.NewScanner(io.LimitReader(f, info.Size()-start))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	var lines [][]byte
	first := start > 0
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		if !matches(sc.Bytes()) {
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
	"models":       {http.MethodGet},
	"defaults":     {http.MethodGet, http.MethodPut},
	"egress":       {http.MethodGet, http.MethodPut},
	"hosted-tools": {http.MethodGet},
	"requests":     {http.MethodGet},
	"keys":         {http.MethodGet},
}

func dotSegment(path string) bool {
	return slices.ContainsFunc(strings.Split(path, "/"), func(segment string) bool {
		return segment == "." || segment == ".."
	})
}

func modelPath(rest string) bool {
	if rest == "" {
		return false
	}
	return !slices.Contains(strings.Split(rest, "/"), "")
}

func (s *Server) adminGateway(w http.ResponseWriter, r *http.Request, _ Session) {
	path := r.PathValue("path")
	if dotSegment(path) {
		httpx.Error(w, http.StatusNotFound, "not an admin gateway path")
		return
	}
	head, rest, _ := strings.Cut(path, "/")
	upstream := "/control/" + path
	methods := gatewayAdminPaths[head]
	switch {
	case head == "prices" && modelPath(rest) && (r.Method == http.MethodPut || r.Method == http.MethodDelete):
		upstream = "/control/prices/" + url.PathEscape(rest)
	case head == "hosted-tools" && rest != "" && !strings.Contains(rest, "/") && (r.Method == http.MethodPut || r.Method == http.MethodDelete):
	case head == "keys" && rest != "" && strings.HasSuffix(rest, "/models") && r.Method == http.MethodGet:
		id, cut := strings.CutSuffix(rest, "/models")
		if !cut || strings.Contains(id, "/") {
			httpx.Error(w, http.StatusNotFound, "not an admin gateway path")
			return
		}
		if _, err := tenant.Parse(id); err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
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
	s.gateway.proxy(w, r, upstream)
}

func containsMethod(methods []string, m string) bool {
	return slices.Contains(methods, m)
}
