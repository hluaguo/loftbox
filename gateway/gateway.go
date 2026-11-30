package gateway

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/metrics"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

const (
	maxRequestBytes  = 32 << 20
	maxResponseBytes = 64 << 20
)

type Provider struct {
	Name    string  `json:"name"`
	Keyless bool    `json:"keyless,omitempty"`
	Models  []Model `json:"models,omitempty"`
}

type Config struct {
	DB                   string                 `json:"db"`
	Control              string                 `json:"control"`
	InferenceLoopback    string                 `json:"inferenceLoopback,omitempty"`
	Slots                int                    `json:"slots"`
	SecretsDir           string                 `json:"secretsDir"`
	AdminTokenFile       string                 `json:"adminTokenFile"`
	EgressTokenFile      string                 `json:"egressTokenFile"`
	GuestURL             string                 `json:"guestUrl"`
	Providers            []Provider             `json:"providers"`
	Defaults             Defaults               `json:"defaults"`
	RequestRetentionDays int                    `json:"requestRetentionDays"`
	ToolPrices           map[HostedTool]float64 `json:"toolPrices,omitempty"`
	Egress               EgressPolicy           `json:"egress"`
}

type upstreamKey struct {
	key     secret.Value
	keyless bool
}

const defaultRequestRetention = 30 * 24 * time.Hour

type Gateway struct {
	store       *Store
	retention   time.Duration
	pruneMu     sync.Mutex
	pruned      time.Time
	clock       clock.Clock
	log         *slog.Logger
	prices      Prices
	providers   []Provider
	keys        map[string]upstreamKey
	adminToken  secret.Value
	egressToken secret.Value
	guestURL    string
	upstream    *http.Client
	limiter     *limiter
	metrics     gatewayMetrics

	mu       sync.Mutex
	catalog  map[string]Model
	policyMu sync.Mutex
}

type gatewayMetrics struct {
	registry  *metrics.Registry
	requests  metrics.Vec
	tokens    metrics.Vec
	cost      metrics.Vec
	latency   metrics.Vec
	spend     metrics.Vec
	refusals  metrics.Vec
	budgetUSD metrics.Vec
}

func newMetrics() gatewayMetrics {
	r := &metrics.Registry{}
	return gatewayMetrics{
		registry:  r,
		requests:  r.Counter("loftbox_gateway_requests_total", "Inference requests by model and status.", "model", "status"),
		tokens:    r.Counter("loftbox_gateway_tokens_total", "Metered tokens by model and kind.", "model", "kind"),
		cost:      r.Counter("loftbox_gateway_cost_usd_total", "Metered cost in USD by model.", "model"),
		latency:   r.Counter("loftbox_gateway_latency_ms_total", "Summed request latency in milliseconds by model.", "model"),
		spend:     r.Gauge("loftbox_gateway_budget_spent_usd", "Spend in the current budget period by tenant.", "tenant"),
		budgetUSD: r.Gauge("loftbox_gateway_budget_usd", "Budget for the current period by tenant.", "tenant"),
		refusals:  r.Counter("loftbox_gateway_refusals_total", "Requests refused before forwarding, by reason.", "reason"),
	}
}

type Options struct {
	Clock    clock.Clock
	Log      *slog.Logger
	Upstream *http.Client
	Prices   *Prices
}

func New(ctx context.Context, cfg Config, opts Options) (*Gateway, error) {
	if err := cfg.Defaults.validate(); err != nil {
		return nil, err
	}
	if err := validateToolPrices(cfg.ToolPrices); err != nil {
		return nil, err
	}
	if err := cfg.Egress.Validate(); err != nil {
		return nil, err
	}
	if cfg.RequestRetentionDays < 0 {
		return nil, fmt.Errorf("requestRetentionDays %d must not be negative", cfg.RequestRetentionDays)
	}
	g := &Gateway{
		clock:     opts.Clock,
		log:       opts.Log,
		providers: cfg.Providers,
		keys:      map[string]upstreamKey{},
		guestURL:  cfg.GuestURL,
		upstream:  opts.Upstream,
		metrics:   newMetrics(),
	}
	if g.clock == nil {
		g.clock = clock.Real{}
	}
	if g.log == nil {
		g.log = slog.New(slog.DiscardHandler)
	}
	if g.upstream == nil {
		g.upstream = httpx.Streaming(httpx.StreamIdleTimeout)
	}
	if opts.Prices != nil {
		g.prices = *opts.Prices
	} else {
		p, err := EmbeddedPrices()
		if err != nil {
			return nil, err
		}
		g.prices = p
	}
	if err := g.loadSecrets(cfg); err != nil {
		return nil, err
	}
	store, err := OpenStore(ctx, cfg.DB)
	if err != nil {
		return nil, err
	}
	g.store = store
	g.retention = defaultRequestRetention
	if cfg.RequestRetentionDays > 0 {
		g.retention = time.Duration(cfg.RequestRetentionDays) * 24 * time.Hour
	}
	g.prune(ctx, g.clock.Now())
	g.limiter = newLimiter(g.clock)
	if err := store.PutSetting(ctx, settingDefaults, cfg.Defaults, true); err != nil {
		return nil, err
	}
	toolPrices := cfg.ToolPrices
	if toolPrices == nil {
		toolPrices = map[HostedTool]float64{}
	}
	if err := store.PutSetting(ctx, settingToolPrices, toolPrices, true); err != nil {
		return nil, err
	}
	if err := store.PutSetting(ctx, settingEgress, cfg.Egress, true); err != nil {
		return nil, err
	}
	if _, err := g.Catalog(ctx); err != nil {
		return nil, err
	}
	return g, nil
}

func (g *Gateway) Close() error { return g.store.Close() }

func (g *Gateway) prune(ctx context.Context, now time.Time) {
	if g.retention <= 0 || g.store == nil {
		return
	}
	removed, err := g.store.PruneRequests(ctx, now.Add(-g.retention))
	if err != nil {
		g.log.Error("prune request log", "err", err)
		return
	}
	if removed > 0 {
		g.log.Info("pruned request log", "rows", removed, "retention", g.retention.String())
	}
}

func (g *Gateway) pruneDue(ctx context.Context) {
	now := g.clock.Now()
	g.pruneMu.Lock()
	due := g.pruned.IsZero() || now.Sub(g.pruned) >= time.Hour
	if due {
		g.pruned = now
	}
	g.pruneMu.Unlock()
	if due {
		g.prune(ctx, now)
	}
}

func (g *Gateway) loadSecrets(cfg Config) error {
	var err error
	if g.adminToken, err = secret.ReadFile(cfg.AdminTokenFile); err != nil {
		return fmt.Errorf("admin token: %w", err)
	}
	if g.egressToken, err = secret.ReadFile(cfg.EgressTokenFile); err != nil {
		return fmt.Errorf("egress token: %w", err)
	}
	for _, p := range cfg.Providers {
		if p.Keyless {
			g.keys[p.Name] = upstreamKey{keyless: true}
			continue
		}
		key, err := secret.ReadFile(filepath.Join(cfg.SecretsDir, "provider-"+p.Name))
		if errors.Is(err, os.ErrNotExist) {
			g.log.Warn("provider has no key; its models are unavailable", "provider", p.Name)
			continue
		}
		if err != nil {
			return fmt.Errorf("provider %s key: %w", p.Name, err)
		}
		g.keys[p.Name] = upstreamKey{key: key}
	}
	return nil
}

const (
	settingDefaults   = "defaults"
	settingEgress     = "egress"
	settingToolPrices = "tool_prices"
)

func (g *Gateway) Catalog(ctx context.Context) (map[string]Model, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.catalog != nil {
		return g.catalog, nil
	}
	overrides, err := g.store.PriceOverrides(ctx)
	if err != nil {
		return nil, err
	}
	catalog, err := g.baseCatalog()
	if err != nil {
		return nil, err
	}
	for _, m := range overrides {
		if !g.providerConfigured(m.Provider) {
			continue
		}
		if err := m.validate(); err != nil {
			g.log.Warn("ignoring invalid price override", "model", m.ID, "err", err)
			continue
		}
		if m.Cost == nil {
			g.log.Warn("ignoring invalid price override", "model", m.ID, "reason", "no cost")
			continue
		}
		catalog[m.ID] = m.inherit(catalog[m.ID])
	}
	g.catalog = catalog
	return catalog, nil
}

func (g *Gateway) baseCatalog() (map[string]Model, error) {
	catalog := map[string]Model{}
	for _, p := range g.providers {
		for _, m := range g.prices.Models {
			if m.Provider == p.Name {
				if _, taken := catalog[m.ID]; !taken {
					catalog[m.ID] = m
				}
			}
		}
		for _, m := range p.Models {
			m.Provider = p.Name
			if err := m.validate(); err != nil {
				return nil, fmt.Errorf("provider %s: %w", p.Name, err)
			}
			catalog[m.ID] = m.inherit(catalog[m.ID])
		}
	}
	return catalog, nil
}

func (g *Gateway) invalidate() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.catalog = nil
}

func (g *Gateway) providerConfigured(name string) bool {
	return slices.ContainsFunc(g.providers, func(p Provider) bool { return p.Name == name })
}

func (g *Gateway) operatorBaseURLs() map[string]map[string]bool {
	out := map[string]map[string]bool{}
	add := func(provider, baseURL string) {
		if out[provider] == nil {
			out[provider] = map[string]bool{}
		}
		out[provider][strings.TrimRight(baseURL, "/")] = true
	}
	for _, m := range g.prices.Models {
		add(m.Provider, m.BaseURL)
	}
	for _, p := range g.providers {
		for _, m := range p.Models {
			add(p.Name, m.BaseURL)
		}
	}
	return out
}

func (g *Gateway) carriesOperatorKey(provider string) bool {
	up, ok := g.keys[provider]
	return ok && !up.keyless
}

func (g *Gateway) defaults(ctx context.Context) (Defaults, error) {
	var d Defaults
	if _, err := g.store.Setting(ctx, settingDefaults, &d); err != nil {
		return Defaults{}, err
	}
	if d.Models == nil {
		d.Models = []string{}
	}
	return d, nil
}

func (g *Gateway) toolPrices(ctx context.Context) (map[HostedTool]float64, error) {
	prices := map[HostedTool]float64{}
	if _, err := g.store.Setting(ctx, settingToolPrices, &prices); err != nil {
		return nil, err
	}
	if prices == nil {
		prices = map[HostedTool]float64{}
	}
	return prices, nil
}

func (g *Gateway) Egress(ctx context.Context) (EgressPolicy, error) {
	var p EgressPolicy
	if _, err := g.store.Setting(ctx, settingEgress, &p); err != nil {
		return EgressPolicy{}, err
	}
	return p.unique(), nil
}

func (g *Gateway) effective(k Key, reset Period, now time.Time) Key {
	if start := reset.Start(now); k.PeriodStart.Before(start) {
		k.SpentUSD = 0
		k.PeriodStart = start
	}
	return k
}

type limiter struct {
	mu      sync.Mutex
	clock   clock.Clock
	buckets map[tenant.ID]*bucket
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newLimiter(c clock.Clock) *limiter {
	return &limiter{clock: c, buckets: map[tenant.ID]*bucket{}}
}

func (l *limiter) allow(id tenant.ID, rpm int) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock.Now()
	capacity := float64(rpm)
	b, ok := l.buckets[id]
	if !ok {
		b = &bucket{tokens: capacity, last: now}
		l.buckets[id] = b
	}
	b.tokens = min(capacity, b.tokens+now.Sub(b.last).Minutes()*capacity)
	b.last = now
	if b.tokens < 1 {
		return false, time.Duration((1 - b.tokens) / capacity * float64(time.Minute))
	}
	b.tokens--
	return true, 0
}
