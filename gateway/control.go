package gateway

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type role int

const (
	roleNone role = iota
	roleEgress
	roleAdmin
)

func (g *Gateway) role(r *http.Request) role {
	presented, ok := secret.FromRequest(r)
	switch {
	case !ok:
		return roleNone
	case presented.Equal(g.adminToken):
		return roleAdmin
	case presented.Equal(g.egressToken):
		return roleEgress
	}
	return roleNone
}

func (g *Gateway) require(min role, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if g.role(r) < min {
			httpx.Error(w, http.StatusUnauthorized, "control token required")
			return
		}
		if min == roleAdmin && r.Method != http.MethodGet {
			g.policyMu.Lock()
			defer g.policyMu.Unlock()
		}
		h(w, r)
	}
}

func (g *Gateway) Control() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", g.metricsHandler())
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /control/egress", g.require(roleEgress, g.getEgress))
	mux.HandleFunc("PUT /control/egress", g.require(roleAdmin, g.putEgress))
	mux.HandleFunc("GET /control/keys", g.require(roleAdmin, g.listKeys))
	mux.HandleFunc("POST /control/keys/{tenant}", g.require(roleAdmin, g.issueKey))
	mux.HandleFunc("GET /control/keys/{tenant}", g.require(roleAdmin, g.getKey))
	mux.HandleFunc("PATCH /control/keys/{tenant}", g.require(roleAdmin, g.patchKey))
	mux.HandleFunc("DELETE /control/keys/{tenant}", g.require(roleAdmin, g.deleteKey))
	mux.HandleFunc("GET /control/keys/{tenant}/models", g.require(roleAdmin, g.tenantModels))
	mux.HandleFunc("GET /control/models", g.require(roleAdmin, g.listCatalog))
	mux.HandleFunc("PUT /control/prices/{model}", g.require(roleAdmin, g.putPrice))
	mux.HandleFunc("DELETE /control/prices/{model}", g.require(roleAdmin, g.deletePrice))
	mux.HandleFunc("GET /control/hosted-tools", g.require(roleAdmin, g.getHostedTools))
	mux.HandleFunc("PUT /control/hosted-tools/{tool}", g.require(roleAdmin, g.putHostedTool))
	mux.HandleFunc("DELETE /control/hosted-tools/{tool}", g.require(roleAdmin, g.deleteHostedTool))
	mux.HandleFunc("GET /control/defaults", g.require(roleAdmin, g.getDefaults))
	mux.HandleFunc("PUT /control/defaults", g.require(roleAdmin, g.putDefaults))
	mux.HandleFunc("GET /control/requests", g.require(roleAdmin, g.listRequests))
	return mux
}

func (g *Gateway) metricsHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defaults, derr := g.defaults(r.Context())
		keys, kerr := g.store.Keys(r.Context())
		if derr == nil && kerr == nil {
			g.metrics.spend.Reset()
			g.metrics.budgetUSD.Reset()
			now := g.clock.Now()
			for _, k := range keys {
				k = g.effective(k, defaults.BudgetReset, now)
				g.metrics.spend.Set(k.SpentUSD, string(k.Tenant))
				g.metrics.budgetUSD.Set(k.BudgetUSD, string(k.Tenant))
			}
		}
		g.metrics.registry.Handler().ServeHTTP(w, r)
	})
}

func pathTenant(w http.ResponseWriter, r *http.Request) (tenant.ID, bool) {
	id, err := tenant.Parse(r.PathValue("tenant"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return "", false
	}
	return id, true
}

type egressView struct {
	EgressPolicy
	ProviderHosts []string `json:"providerHosts"`
}

func (g *Gateway) getEgress(w http.ResponseWriter, r *http.Request) {
	p, err := g.Egress(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "egress policy unavailable")
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	models := make([]Model, 0, len(catalog))
	for _, m := range catalog {
		models = append(models, m)
	}
	httpx.WriteJSON(w, http.StatusOK, egressView{EgressPolicy: p, ProviderHosts: ProviderHosts(models)})
}

func (g *Gateway) putEgress(w http.ResponseWriter, r *http.Request) {
	var p EgressPolicy
	if err := httpx.DecodeJSON(r.Body, &p, 1<<20); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := p.Validate(); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	p = p.unique()
	if err := g.store.PutSetting(r.Context(), settingEgress, p, false); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, p)
}

func (g *Gateway) listKeys(w http.ResponseWriter, r *http.Request) {
	keys, err := g.store.Keys(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "list failed")
		return
	}
	defaults, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return
	}
	now := g.clock.Now()
	for i := range keys {
		keys[i] = g.effective(keys[i], defaults.BudgetReset, now)
	}
	if keys == nil {
		keys = []Key{}
	}
	httpx.WriteJSON(w, http.StatusOK, keys)
}

func (g *Gateway) issueKey(w http.ResponseWriter, r *http.Request) {
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	defaults, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	now := g.clock.Now()
	k := Key{
		Tenant:             id,
		AllowedModels:      entitled(defaults.Models, catalog),
		AllowedHostedTools: entitledTools(defaults.AllowedHostedTools, prices),
		BudgetUSD:          defaults.BudgetUSD,
		HourlyLimitUSD:     defaults.HourlyLimitUSD,
		RPM:                defaults.RPM,
		PeriodStart:        defaults.BudgetReset.Start(now),
	}
	value, err := secret.Generate(32)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "key generation failed")
		return
	}
	if err := g.store.PutKey(r.Context(), k, value.Hash(), now); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	w.Header().Set("Content-Type", "text/plain")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = value.WriteTo(w)
}

func entitled(models []string, catalog map[string]Model) []string {
	out := []string{}
	for _, id := range models {
		if m, ok := catalog[id]; ok && m.Cost != nil && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

func entitledTools(tools []HostedTool, prices map[HostedTool]float64) []HostedTool {
	out := []HostedTool{}
	for _, t := range tools {
		if _, ok := prices[t]; ok && t.Valid() && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return out
}

func (g *Gateway) loadKey(w http.ResponseWriter, r *http.Request) (Key, bool) {
	id, ok := pathTenant(w, r)
	if !ok {
		return Key{}, false
	}
	k, err := g.store.Key(r.Context(), id)
	if errors.Is(err, ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "no key for tenant")
		return Key{}, false
	}
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "lookup failed")
		return Key{}, false
	}
	defaults, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return Key{}, false
	}
	return g.effective(k, defaults.BudgetReset, g.clock.Now()), true
}

func (g *Gateway) getKey(w http.ResponseWriter, r *http.Request) {
	if k, ok := g.loadKey(w, r); ok {
		httpx.WriteJSON(w, http.StatusOK, k)
	}
}

type keyPatch struct {
	AllowedModels      *[]string     `json:"allowedModels"`
	AllowedHostedTools *[]HostedTool `json:"allowedHostedTools"`
	BudgetUSD          *float64      `json:"budgetUsd"`
	HourlyLimitUSD     *float64      `json:"hourlyLimitUsd"`
	RPM                *int          `json:"rpm"`
	Disabled           *bool         `json:"disabled"`
	ResetSpend         bool          `json:"resetSpend"`
}

func (g *Gateway) patchKey(w http.ResponseWriter, r *http.Request) {
	k, ok := g.loadKey(w, r)
	if !ok {
		return
	}
	var p keyPatch
	if err := httpx.DecodeJSON(r.Body, &p, 1<<20); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if p.AllowedModels != nil {
		catalog, err := g.Catalog(r.Context())
		if err != nil {
			httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
			return
		}
		for _, id := range *p.AllowedModels {
			if m, ok := catalog[id]; !ok || m.Cost == nil {
				if slices.Contains(k.AllowedModels, id) {
					continue
				}
				httpx.Error(w, http.StatusBadRequest, "model "+id+" is not served with a price")
				return
			}
		}
		k.AllowedModels = entitled(*p.AllowedModels, catalog)
	}
	if p.AllowedHostedTools != nil {
		prices, err := g.toolPrices(r.Context())
		if err != nil {
			httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
			return
		}
		for _, t := range *p.AllowedHostedTools {
			if !t.Valid() {
				httpx.Error(w, http.StatusBadRequest, "unknown hosted tool "+string(t))
				return
			}
			if _, ok := prices[t]; !ok {
				if slices.Contains(k.AllowedHostedTools, t) {
					continue
				}
				httpx.Error(w, http.StatusBadRequest, "hosted tool "+string(t)+" requires a price before it can be allowed")
				return
			}
		}
		k.AllowedHostedTools = entitledTools(*p.AllowedHostedTools, prices)
	}
	if p.BudgetUSD != nil {
		if *p.BudgetUSD < 0 {
			httpx.Error(w, http.StatusBadRequest, "budget must not be negative")
			return
		}
		k.BudgetUSD = *p.BudgetUSD
	}
	if p.HourlyLimitUSD != nil {
		if *p.HourlyLimitUSD < 0 {
			httpx.Error(w, http.StatusBadRequest, "hourly limit must not be negative")
			return
		}
		k.HourlyLimitUSD = *p.HourlyLimitUSD
	}
	if p.RPM != nil {
		if *p.RPM <= 0 {
			httpx.Error(w, http.StatusBadRequest, "rpm must be positive")
			return
		}
		k.RPM = *p.RPM
	}
	if p.Disabled != nil {
		k.Disabled = *p.Disabled
	}
	if err := g.store.UpdateKey(r.Context(), k, p.ResetSpend); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	g.getKey(w, r)
}

func (g *Gateway) deleteKey(w http.ResponseWriter, r *http.Request) {
	id, ok := pathTenant(w, r)
	if !ok {
		return
	}
	if err := g.store.DeleteKey(r.Context(), id); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "delete failed")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type guestModel struct {
	ID            string `json:"id"`
	Provider      string `json:"provider"`
	API           API    `json:"api"`
	BaseURL       string `json:"baseUrl"`
	Name          string `json:"name"`
	Description   string `json:"description,omitempty"`
	ContextWindow int64  `json:"contextWindow"`
	MaxTokens     int64  `json:"maxTokens"`
	Cost          Cost   `json:"cost"`

	Capabilities *Capabilities `json:"capabilities,omitempty"`
}

func (g *Gateway) tenantModels(w http.ResponseWriter, r *http.Request) {
	k, ok := g.loadKey(w, r)
	if !ok {
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	defaults, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return
	}
	order := append(slices.Clone(defaults.Models), k.AllowedModels...)
	out := []guestModel{}
	for _, id := range order {
		m, ok := catalog[id]
		if !ok || m.Cost == nil || !k.allows(id) || slices.ContainsFunc(out, func(x guestModel) bool { return x.ID == id }) {
			continue
		}
		out = append(out, guestModel{ID: m.ID, Provider: m.Provider, API: m.API, BaseURL: m.API.guestBaseURL(g.guestURL), Name: m.label(), Description: m.about(), ContextWindow: m.ContextWindow, MaxTokens: m.MaxTokens, Cost: *m.Cost, Capabilities: m.Capabilities})
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (g *Gateway) listCatalog(w http.ResponseWriter, r *http.Request) {
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	out := make([]Model, 0, len(catalog))
	for _, m := range catalog {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b Model) int {
		if a.Provider != b.Provider {
			if a.Provider < b.Provider {
				return -1
			}
			return 1
		}
		if a.ID < b.ID {
			return -1
		}
		return 1
	})
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (g *Gateway) putPrice(w http.ResponseWriter, r *http.Request) {
	var m Model
	if err := httpx.DecodeJSON(r.Body, &m, 1<<20); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	m.ID = r.PathValue("model")
	m = m.labeled()
	if err := m.validate(); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if m.Cost == nil || !g.providerConfigured(m.Provider) {
		httpx.Error(w, http.StatusBadRequest, "a price needs a cost and a configured provider")
		return
	}
	if g.carriesOperatorKey(m.Provider) && !g.operatorBaseURLs()[m.Provider][strings.TrimRight(m.BaseURL, "/")] {
		httpx.Error(w, http.StatusBadRequest, "provider "+m.Provider+" holds a key: a model for it must use a base URL the operator configured")
		return
	}
	if err := g.store.PutPrice(r.Context(), m); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	g.invalidate()
	httpx.WriteJSON(w, http.StatusOK, m)
}

func (g *Gateway) deletePrice(w http.ResponseWriter, r *http.Request) {
	base, err := g.baseCatalog()
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	id := r.PathValue("model")
	if err := g.store.DeletePrice(r.Context(), id, base[id].Cost == nil); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "delete failed")
		return
	}
	g.invalidate()
	w.WriteHeader(http.StatusNoContent)
}

type hostedToolPrice struct {
	Tool     HostedTool `json:"tool"`
	PriceUSD float64    `json:"priceUsd"`
}

type hostedToolPriceReq struct {
	PriceUSD *float64 `json:"priceUsd"`
}

func (g *Gateway) getHostedTools(w http.ResponseWriter, r *http.Request) {
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, prices)
}

func (g *Gateway) putHostedTool(w http.ResponseWriter, r *http.Request) {
	tool := HostedTool(r.PathValue("tool"))
	if !tool.Valid() {
		httpx.Error(w, http.StatusBadRequest, "unknown hosted tool "+string(tool))
		return
	}
	var req hostedToolPriceReq
	if err := httpx.DecodeJSON(r.Body, &req, 1<<16); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.PriceUSD == nil || *req.PriceUSD < 0 {
		httpx.Error(w, http.StatusBadRequest, "priceUsd must be a non-negative number")
		return
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	prices[tool] = *req.PriceUSD
	if err := g.store.PutSetting(r.Context(), settingToolPrices, prices, false); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, hostedToolPrice{Tool: tool, PriceUSD: *req.PriceUSD})
}

func (g *Gateway) deleteHostedTool(w http.ResponseWriter, r *http.Request) {
	tool := HostedTool(r.PathValue("tool"))
	if !tool.Valid() {
		httpx.Error(w, http.StatusBadRequest, "unknown hosted tool "+string(tool))
		return
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	delete(prices, tool)
	if err := g.store.DeleteHostedToolPrice(r.Context(), tool, prices); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (g *Gateway) getDefaults(w http.ResponseWriter, r *http.Request) {
	d, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	d.Models = entitled(d.Models, catalog)
	d.AllowedHostedTools = entitledTools(d.AllowedHostedTools, prices)
	httpx.WriteJSON(w, http.StatusOK, d)
}

func (g *Gateway) putDefaults(w http.ResponseWriter, r *http.Request) {
	var d Defaults
	if err := httpx.DecodeJSON(r.Body, &d, 1<<20); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := d.validate(); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "hosted tool prices unavailable")
		return
	}
	previous, err := g.defaults(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "settings unavailable")
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "catalog unavailable")
		return
	}
	for _, id := range d.Models {
		if model, ok := catalog[id]; !ok || model.Cost == nil {
			if slices.Contains(previous.Models, id) {
				continue
			}
			httpx.Error(w, http.StatusBadRequest, "model "+id+" is not served with a price")
			return
		}
	}
	d.Models = entitled(d.Models, catalog)
	for _, tool := range d.AllowedHostedTools {
		if _, ok := prices[tool]; !ok {
			if slices.Contains(previous.AllowedHostedTools, tool) {
				continue
			}
			httpx.Error(w, http.StatusBadRequest, "hosted tool "+string(tool)+" requires a price before it can be allowed")
			return
		}
	}
	d.AllowedHostedTools = entitledTools(d.AllowedHostedTools, prices)
	if err := g.store.PutSetting(r.Context(), settingDefaults, d, false); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "save failed")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, d)
}

func (g *Gateway) listRequests(w http.ResponseWriter, r *http.Request) {
	var id tenant.ID
	if raw := r.URL.Query().Get("tenant"); raw != "" {
		parsed, err := tenant.Parse(raw)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		id = parsed
	}
	limit := 100
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 || n > 1000 {
			httpx.Error(w, http.StatusBadRequest, "limit must be 1-1000")
			return
		}
		limit = n
	}
	since, err := sinceQuery(r)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	reqs, err := g.store.Requests(r.Context(), id, since, limit)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "list failed")
		return
	}
	if reqs == nil {
		reqs = []Request{}
	}
	httpx.WriteJSON(w, http.StatusOK, reqs)
}

const maxSinceSeconds = math.MaxInt64 / 1000

func sinceQuery(r *http.Request) (time.Time, error) {
	raw := r.URL.Query().Get("since")
	if raw == "" {
		return time.Time{}, nil
	}
	seconds, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || seconds < 0 || seconds > maxSinceSeconds {
		return time.Time{}, fmt.Errorf("since must be unix seconds")
	}
	return time.Unix(seconds, 0).UTC(), nil
}
