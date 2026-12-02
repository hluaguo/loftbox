package gateway

import (
	"errors"
	"net/http"
	"slices"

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
	mux.HandleFunc("POST /control/keys/{tenant}", g.require(roleAdmin, g.issueKey))
	mux.HandleFunc("GET /control/keys/{tenant}/models", g.require(roleAdmin, g.tenantModels))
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
