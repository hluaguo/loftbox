package gateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

var forwardedHeaders = []string{"Content-Type", "Accept", "Anthropic-Version", "Anthropic-Beta"}

func (g *Gateway) Inference() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/models", g.listModels)
	for path, api := range servedPaths {
		mux.Handle("POST "+path, g.infer(api))
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		Completions.writeError(w, http.StatusNotFound, "not_found", "the Loftbox gateway serves only /v1/chat/completions, /v1/responses, /v1/messages and /v1/models")
	})
	return mux
}

func (g *Gateway) authenticate(r *http.Request) (Key, *refusal) {
	presented, ok := secret.FromRequest(r)
	if !ok {
		return Key{}, refuse(http.StatusUnauthorized, "authentication_error", "missing gateway key")
	}
	k, err := g.store.KeyByHash(r.Context(), presented.Hash())
	if errors.Is(err, ErrNotFound) {
		return Key{}, refuse(http.StatusUnauthorized, "authentication_error", "unknown gateway key")
	}
	if err != nil {
		g.log.Error("key lookup", "err", err)
		return Key{}, refuse(http.StatusInternalServerError, "internal_error", "key lookup failed")
	}
	if k.Disabled {
		return Key{}, refuse(http.StatusForbidden, "key_disabled", "this gateway key is disabled")
	}
	return k, nil
}

type modelList struct {
	Object string      `json:"object"`
	Data   []modelInfo `json:"data"`
}

type modelInfo struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	OwnedBy string `json:"owned_by"`
	API     API    `json:"api"`
}

func (g *Gateway) listModels(w http.ResponseWriter, r *http.Request) {
	k, ref := g.authenticate(r)
	if ref != nil {
		Completions.writeError(w, ref.status, ref.code, ref.msg)
		return
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		Completions.writeError(w, http.StatusInternalServerError, "internal_error", "catalog unavailable")
		return
	}
	out := modelList{Object: "list", Data: []modelInfo{}}
	for _, id := range k.AllowedModels {
		if m, ok := catalog[id]; ok {
			out.Data = append(out.Data, modelInfo{ID: m.ID, Object: "model", OwnedBy: m.Provider, API: m.API})
		}
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (g *Gateway) infer(api API) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := g.clock.Now()
		k, model, p, prices, ref := g.admit(api, r)
		if ref != nil {
			g.metrics.refusals.Add(1, ref.code)
			api.writeRefusal(w, ref)
			return
		}
		rec := Request{ID: newID(), TS: start, Tenant: k.Tenant, Model: model.ID, Provider: model.Provider}
		m := &meter{api: api, dropUsage: p.injectedUsage, webSearchOpt: p.usedWebSearchOpt}
		rec.Status = g.forward(w, r, api, model, p, m)
		m.finalize(rec.Status)
		if m.seen || len(m.usage.HostedTools) > 0 {
			rec.TokensIn, rec.TokensOut, rec.CacheRead, rec.CacheWrite = m.usage.In, m.usage.Out, m.usage.CacheRead, m.usage.CacheWrite
			rec.CostUSD = model.Cost.USD(m.usage) + hostedCost(m.usage.HostedTools, prices)
		}
		rec.LatencyMS = g.clock.Now().Sub(start).Milliseconds()
		g.record(context.WithoutCancel(r.Context()), rec)
	})
}

func (g *Gateway) checkHourly(ctx context.Context, k Key, now time.Time) *refusal {
	if k.HourlyLimitUSD <= 0 {
		return nil
	}
	charges, err := g.store.HourlyRequests(ctx, k.Tenant, now.Add(-time.Hour))
	if err != nil {
		return refuse(http.StatusInternalServerError, "internal_error", "hourly spend unavailable")
	}
	var total float64
	for _, c := range charges {
		total += c.CostUSD
	}
	if total < k.HourlyLimitUSD {
		return nil
	}
	wait := time.Hour
	remaining := total
	for _, c := range charges {
		remaining -= c.CostUSD
		if remaining < k.HourlyLimitUSD {
			wait = max(c.TS.Add(time.Hour).Sub(now), time.Second)
			break
		}
	}
	return refuseRetry(http.StatusTooManyRequests, "loftbox_budget", wait, "hourly spend limit of $%.2f reached", k.HourlyLimitUSD)
}

func (g *Gateway) admit(api API, r *http.Request) (Key, Model, *prepared, map[HostedTool]float64, *refusal) {
	k, ref := g.authenticate(r)
	if ref != nil {
		return Key{}, Model{}, nil, nil, ref
	}
	prices, err := g.toolPrices(r.Context())
	if err != nil {
		return Key{}, Model{}, nil, nil, refuse(http.StatusInternalServerError, "internal_error", "hosted tool prices unavailable")
	}
	raw, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, maxRequestBytes))
	if err != nil {
		return Key{}, Model{}, nil, nil, refuse(http.StatusRequestEntityTooLarge, "request_too_large", "request body over %d bytes", maxRequestBytes)
	}
	p, ref := prepare(api, raw, k.allowedToolSet(prices))
	if ref != nil {
		return Key{}, Model{}, nil, nil, ref
	}
	catalog, err := g.Catalog(r.Context())
	if err != nil {
		return Key{}, Model{}, nil, nil, refuse(http.StatusInternalServerError, "internal_error", "catalog unavailable")
	}
	model, ok := catalog[p.model]
	switch {
	case !ok:
		return Key{}, Model{}, nil, nil, refuse(http.StatusNotFound, "model_not_found", "model %s is not served", p.model)
	case model.API != api:
		return Key{}, Model{}, nil, nil, refuse(http.StatusBadRequest, "wrong_format", "model %s is served as %s, not on this path", p.model, model.API)
	case !k.allows(p.model):
		return Key{}, Model{}, nil, nil, refuse(http.StatusForbidden, "model_not_entitled", "model %s is not entitled for this key", p.model)
	case model.Cost == nil:
		return Key{}, Model{}, nil, nil, refuse(http.StatusForbidden, "model_not_priced", "model %s has no price", p.model)
	}
	defaults, err := g.defaults(r.Context())
	if err != nil {
		return Key{}, Model{}, nil, nil, refuse(http.StatusInternalServerError, "internal_error", "settings unavailable")
	}
	now := g.clock.Now()
	if eff := g.effective(k, defaults.BudgetReset, now); eff.SpentUSD >= eff.BudgetUSD {
		var wait time.Duration
		if next, ok := defaults.BudgetReset.Next(now); ok {
			wait = max(next.Sub(now), time.Second)
		}
		return Key{}, Model{}, nil, nil, refuseRetry(http.StatusTooManyRequests, "loftbox_budget", wait, "budget of $%.2f is used up for this period", eff.BudgetUSD)
	}
	if ref := g.checkHourly(r.Context(), k, now); ref != nil {
		return Key{}, Model{}, nil, nil, ref
	}
	if ok, wait := g.limiter.allow(k.Tenant, k.RPM); !ok {
		return Key{}, Model{}, nil, nil, refuseRetry(http.StatusTooManyRequests, "loftbox_budget", max(wait, time.Second), "rate limit of %d requests per minute; retry in %s", k.RPM, wait.Round(time.Second))
	}
	if _, ok := g.keys[model.Provider]; !ok {
		return Key{}, Model{}, nil, nil, refuse(http.StatusServiceUnavailable, "provider_unavailable", "provider %s has no key configured", model.Provider)
	}
	return k, model, p, prices, nil
}

func (g *Gateway) forward(w http.ResponseWriter, r *http.Request, api API, model Model, p *prepared, m *meter) int {
	upCtx := context.WithoutCancel(r.Context())
	req, err := http.NewRequestWithContext(upCtx, http.MethodPost, strings.TrimRight(model.BaseURL, "/")+api.upstreamPath(), bytes.NewReader(p.body))
	if err != nil {
		api.writeError(w, http.StatusBadGateway, "upstream_error", "bad upstream URL")
		return http.StatusBadGateway
	}
	for _, h := range forwardedHeaders {
		if v := r.Header.Values(h); len(v) > 0 {
			req.Header[h] = v
		}
	}
	req.Header.Set("Content-Type", "application/json")
	if up := g.keys[model.Provider]; !up.keyless {
		api.setAuth(req.Header, up.key.SetHeader)
	} else if api == Messages && req.Header.Get("Anthropic-Version") == "" {
		req.Header.Set("Anthropic-Version", "2023-06-01")
	}
	resp, err := g.upstream.Do(req)
	if err != nil {
		g.log.Warn("upstream request failed", "model", model.ID, "err", err)
		api.writeError(w, http.StatusBadGateway, "upstream_error", "provider unreachable")
		return http.StatusBadGateway
	}
	defer resp.Body.Close()
	for _, h := range []string{"Content-Type", "Retry-After"} {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	sse := strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream")
	if sse {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
	}
	w.WriteHeader(resp.StatusCode)
	client := &lenientWriter{w: w}
	flush := func() {
		if f, ok := w.(http.Flusher); ok && client.err == nil {
			f.Flush()
		}
	}
	switch {
	case resp.StatusCode >= 300:
		_, _ = io.Copy(client, io.LimitReader(resp.Body, maxResponseBytes))
	case sse:
		if err := m.stream(resp.Body, client, flush); err != nil {
			g.log.Warn("upstream stream ended early", "model", model.ID, "err", err)
		}
	default:
		data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
		if err != nil {
			g.log.Warn("upstream body", "model", model.ID, "err", err)
		}
		m.body(data)
		_, _ = client.Write(data)
	}
	return resp.StatusCode
}

type lenientWriter struct {
	w   io.Writer
	err error
}

func (l *lenientWriter) Write(p []byte) (int, error) {
	if l.err == nil {
		_, l.err = l.w.Write(p)
	}
	return len(p), nil
}

func (g *Gateway) record(ctx context.Context, rec Request) {
	defaults, err := g.defaults(ctx)
	if err != nil {
		g.log.Error("settings", "err", err)
	}
	if math.IsNaN(rec.CostUSD) || rec.CostUSD < 0 {
		rec.CostUSD = 0
	}
	if err := g.store.Record(ctx, rec, defaults.BudgetReset.Start(rec.TS)); err != nil {
		g.log.Error("record request", "tenant", rec.Tenant, "err", err)
	}
	g.pruneDue(ctx)
	status := strconv.Itoa(rec.Status)
	g.metrics.requests.Add(1, rec.Model, status)
	g.metrics.tokens.Add(float64(rec.TokensIn), rec.Model, "input")
	g.metrics.tokens.Add(float64(rec.TokensOut), rec.Model, "output")
	g.metrics.tokens.Add(float64(rec.CacheRead), rec.Model, "cache_read")
	g.metrics.tokens.Add(float64(rec.CacheWrite), rec.Model, "cache_write")
	g.metrics.cost.Add(rec.CostUSD, rec.Model)
	g.metrics.latency.Add(float64(rec.LatencyMS), rec.Model)
	g.log.Info("request", "id", rec.ID, "tenant", rec.Tenant, "model", rec.Model, "status", rec.Status, "cost_usd", rec.CostUSD, "latency_ms", rec.LatencyMS)
}

func newID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
