package portal

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"time"

	"loftbox/internal/host/slotvm"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/metrics"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type VMState string

const (
	Stopped  VMState = "stopped"
	Queued   VMState = "queued"
	Starting VMState = "starting"
	Running  VMState = "running"
	Failed   VMState = "failed"
)

type vm struct {
	state      VMState
	slot       addr.Slot
	bound      bool
	since      time.Time
	lastAction time.Time
	key        secret.Value
	reason     string
	stopping   bool
	backupMu   sync.Mutex
}

type VMView struct {
	State  VMState    `json:"state"`
	Slot   *addr.Slot `json:"slot,omitempty"`
	Since  time.Time  `json:"since"`
	Reason string     `json:"reason,omitempty"`
	Queue  int        `json:"queuePosition,omitempty"`
}

type LoftdStatus struct {
	Ready     bool            `json:"ready"`
	Busy      bool            `json:"busy"`
	LastInput int64           `json:"lastInput"`
	Agents    json.RawMessage `json:"agents"`
	Desktop   struct {
		Control   bool  `json:"control"`
		LastInput int64 `json:"lastInput"`
	} `json:"desktop"`
	Cua  json.RawMessage `json:"cua"`
	Disk json.RawMessage `json:"disk"`
}

type StatusProber interface {
	Status(ctx context.Context, s addr.Slot, id tenant.ID, key secret.Value) (LoftdStatus, error)
}

type HTTPProber struct{ Client *http.Client }

func (p HTTPProber) Status(ctx context.Context, s addr.Slot, id tenant.ID, key secret.Value) (LoftdStatus, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.HostFwd().URL()+"/status", nil)
	if err != nil {
		return LoftdStatus{}, fmt.Errorf("status request: %w", err)
	}
	req.Header.Set("X-Loftbox-Tenant", string(id))
	key.SetHeader(req.Header, "X-Loftbox-Key", "")
	resp, err := p.Client.Do(req)
	if err != nil {
		return LoftdStatus{}, fmt.Errorf("loftd status: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return LoftdStatus{}, fmt.Errorf("loftd status: %d", resp.StatusCode)
	}
	var st LoftdStatus
	if err := json.NewDecoder(resp.Body).Decode(&st); err != nil {
		return LoftdStatus{}, fmt.Errorf("decode loftd status: %w", err)
	}
	return st, nil
}

type manager struct {
	mu       sync.Mutex
	capacity int
	vms      map[tenant.ID]*vm
	slots    map[addr.Slot]tenant.ID
	queue    []tenant.ID

	layout          layout
	slotGIDs        SlotGIDs
	units           Units
	imager          Imager
	prober          StatusProber
	sessionControl  SessionControl
	gateway         *gatewayClient
	store           *store
	clock           clock.Clock
	log             *slog.Logger
	stateMiB        int
	memMiB          int
	slotOverheadMiB int
	memory          slotvm.Memory
	idleTimeout     time.Duration
	readyTimeout    time.Duration
	pollEvery       time.Duration
	egressIdentity  secret.Value
	portalURL       string
	defaultAgent    string
	agents          map[string]AgentConfig

	slotGauge      metrics.Vec
	wakeTime       metrics.Vec
	failures       metrics.Vec
	memoryRefusals metrics.Vec
}

func (m *manager) view(id tenant.ID) VMView {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.viewLocked(id)
}

func (m *manager) viewLocked(id tenant.ID) VMView {
	v, ok := m.vms[id]
	if !ok {
		return VMView{State: Stopped}
	}
	out := VMView{State: v.state, Since: v.since, Reason: v.reason}
	if v.bound {
		s := v.slot
		out.Slot = &s
	}
	if v.state == Queued {
		out.Queue = slices.Index(m.queue, id) + 1
	}
	return out
}

func (m *manager) backend(id tenant.ID) (addr.Slot, secret.Value, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.vms[id]
	if !ok || v.state != Running {
		return 0, secret.Value{}, false
	}
	return v.slot, v.key, true
}

func (m *manager) touch(id tenant.ID) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if v, ok := m.vms[id]; ok {
		v.lastAction = m.clock.Now()
	}
}

func (m *manager) record(ctx context.Context, id tenant.ID, kind, detail string) {
	if err := m.store.event(ctx, Event{TS: m.clock.Now(), Tenant: id, Kind: kind, Detail: detail}); err != nil {
		m.log.Error("record event", "err", err)
	}
}

func (m *manager) rebuild(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.capacity {
		s := addr.Slot(i)
		id, linked := m.layout.boundTenant(s)
		active, err := m.units.Active(ctx, s.Unit())
		if err != nil {
			return err
		}
		if linked && active {
			key, err := m.layout.loftdKey(s)
			if err != nil {
				return fmt.Errorf("slot %d: %w", i, err)
			}
			now := m.clock.Now()
			m.vms[id] = &vm{state: Starting, slot: s, bound: true, since: now, lastAction: now, key: key}
			m.slots[s] = id
			go m.awaitReady(context.WithoutCancel(ctx), id, s, key)
			continue
		}
		if active {
			if err := m.units.Stop(ctx, s.Unit()); err != nil {
				return err
			}
		}
		if err := m.layout.unlink(s); err != nil {
			return err
		}
	}
	m.updateGaugeLocked()
	return nil
}

func (m *manager) updateGaugeLocked() {
	m.slotGauge.Set(float64(len(m.slots)), "bound")
	m.slotGauge.Set(float64(m.capacity-len(m.slots)), "free")
	m.slotGauge.Set(float64(len(m.queue)), "queued")
}

func (m *manager) wake(ctx context.Context, t Tenant) VMView {
	m.mu.Lock()
	defer m.mu.Unlock()
	if v, ok := m.vms[t.ID]; ok && (v.state == Running || v.state == Starting || v.state == Queued) {
		return m.viewLocked(t.ID)
	}
	m.vms[t.ID] = &vm{state: Queued, since: m.clock.Now()}
	m.queue = append(m.queue, t.ID)
	m.dispatchLocked(ctx)
	m.updateGaugeLocked()
	return m.viewLocked(t.ID)
}

func (m *manager) freeSlotLocked(ctx context.Context) (addr.Slot, bool) {
	for i := range m.capacity {
		s := addr.Slot(i)
		if _, taken := m.slots[s]; taken {
			continue
		}
		if active, err := m.units.Active(ctx, s.Unit()); err != nil || active {
			continue
		}
		return s, true
	}
	return 0, false
}

func (m *manager) memoryShort() string {
	if m.memory == nil || m.memMiB <= 0 {
		return ""
	}
	need := m.memMiB + m.slotOverheadMiB
	available, err := m.memory.AvailableMiB()
	if err != nil {
		m.log.Warn("read available memory, waking anyway", "err", err)
		return ""
	}
	if available >= need {
		return ""
	}
	return fmt.Sprintf("waiting for memory: the host has %d MiB available and a slot needs %d MiB (guest.memMiB %d plus %d MiB of slot overhead); free memory on the host, or lower services.loftbox.guest.memMiB or capacity", available, need, m.memMiB, m.slotOverheadMiB)
}

func (m *manager) refuseQueuedLocked(reason string) {
	changed := false
	for _, id := range m.queue {
		if v := m.vms[id]; v != nil && v.state == Queued && v.reason != reason {
			v.reason = reason
			changed = true
		}
	}
	if !changed {
		return
	}
	m.memoryRefusals.Add(1)
	m.log.Warn("wake waiting for memory", "queued", len(m.queue), "reason", reason)
}

func (m *manager) dispatchLocked(ctx context.Context) {
	for len(m.queue) > 0 {
		s, ok := m.freeSlotLocked(ctx)
		if !ok {
			return
		}
		if reason := m.memoryShort(); reason != "" {
			m.refuseQueuedLocked(reason)
			return
		}
		id := m.queue[0]
		m.queue = m.queue[1:]
		v := m.vms[id]
		if v == nil || v.state != Queued {
			continue
		}
		t, err := m.store.tenant(ctx, id)
		if err == nil && t.Suspended {
			err = errors.New("tenant is suspended")
		}
		if err == nil {
			err = m.bindLocked(ctx, t, s, v)
		}
		if err != nil {
			m.failLocked(ctx, id, err)
			continue
		}
	}
}

func (m *manager) resolveAgents(ctx context.Context, id tenant.ID) (string, []resolvedAgent, error) {
	policies, err := m.store.agentPolicies(ctx)
	if err != nil {
		return "", nil, err
	}
	overrides, err := m.store.agentOverridesForTenant(ctx, id)
	if err != nil {
		return "", nil, err
	}
	names := make([]string, 0, len(m.agents))
	for name := range m.agents {
		names = append(names, name)
	}
	slices.Sort(names)
	var out []resolvedAgent
	hasDefault := false
	for _, name := range names {
		cfg := m.agents[name]
		policy, ok := policies[name]
		if !ok {
			policy = cfg.Policy
		}
		enabled := policy.Tenants.Allows(id)
		signIn := policy.SignIn
		if o, ok := overrides[name]; ok {
			if o.Enabled != nil {
				enabled = *o.Enabled
			}
			if o.SignIn != "" {
				signIn = o.SignIn
			}
		}
		if !enabled {
			continue
		}
		if name == m.defaultAgent {
			hasDefault = true
		}
		out = append(out, resolvedAgent{
			Name:        name,
			Label:       cfg.Label,
			SignIn:      signIn,
			SignInHosts: cfg.SignInHosts,
			Token:       m.egressIdentity.HMAC(string(id), name),
		})
	}
	def := ""
	if hasDefault {
		def = m.defaultAgent
	} else if len(out) > 0 {
		def = out[0].Name
	}
	return def, out, nil
}

func (m *manager) bindLocked(ctx context.Context, t Tenant, s addr.Slot, v *vm) error {
	gid, err := m.slotGIDs.GID(s)
	if err != nil {
		return err
	}
	if err := m.layout.checkSlotShare(s, gid); err != nil {
		return err
	}
	if err := m.layout.ensureTenant(ctx, t.ID, m.imager, m.stateMiB); err != nil {
		return err
	}
	if err := m.layout.unlink(s); err != nil {
		return err
	}
	gatewayKey, err := m.gateway.issueKey(ctx, t.ID)
	if err != nil {
		return err
	}
	models, err := m.gateway.models(ctx, t.ID)
	if err != nil {
		return err
	}
	defaultAgent, agents, err := m.resolveAgents(ctx, t.ID)
	if err != nil {
		return err
	}
	terminalToken := m.egressIdentity.HMAC(string(t.ID), "terminal")
	loftdKey, err := secret.Generate(32)
	if err != nil {
		return err
	}
	if err := m.layout.writeConfig(t, s, m.portalURL, gatewayKey, loftdKey, terminalToken, models, defaultAgent, agents); err != nil {
		return err
	}
	if err := m.layout.checkShareFiles(s, gid); err != nil {
		return err
	}
	if err := m.layout.link(s, t.ID); err != nil {
		return err
	}
	m.slots[s] = t.ID
	now := m.clock.Now()
	*v = vm{state: Starting, slot: s, bound: true, since: now, lastAction: now, key: loftdKey}
	if err := m.units.Start(ctx, s.Unit()); err != nil {
		return err
	}
	m.record(ctx, t.ID, "bind", fmt.Sprintf("slot %d", int(s)))
	go m.awaitReady(context.WithoutCancel(ctx), t.ID, s, loftdKey)
	return nil
}

func (m *manager) failLocked(ctx context.Context, id tenant.ID, cause error) {
	m.log.Warn("vm failed", "tenant", id, "err", cause)
	m.failures.Add(1)
	v := m.vms[id]
	if v == nil {
		return
	}
	if v.bound {
		if err := m.units.Stop(ctx, v.slot.Unit()); err != nil {
			m.log.Error("stop failed vm", "tenant", id, "err", err)
		}
		m.releaseLocked(v.slot)
	}
	*v = vm{state: Failed, since: m.clock.Now(), reason: cause.Error()}
	m.record(ctx, id, "failed", cause.Error())
}

func (m *manager) releaseLocked(s addr.Slot) {
	if err := m.layout.unlink(s); err != nil {
		m.log.Error("release slot", "slot", int(s), "err", err)
	}
	delete(m.slots, s)
	m.updateGaugeLocked()
}

func (m *manager) awaitReady(ctx context.Context, id tenant.ID, s addr.Slot, key secret.Value) {
	start := m.clock.Now()
	deadline := start.Add(m.readyTimeout)
	for {
		if st, err := m.prober.Status(ctx, s, id, key); err == nil && st.Ready {
			m.mu.Lock()
			if v := m.vms[id]; v != nil && v.state == Starting && v.slot == s {
				v.state, v.since = Running, m.clock.Now()
				m.wakeTime.Add(m.clock.Now().Sub(start).Seconds())
			}
			m.mu.Unlock()
			m.record(ctx, id, "running", fmt.Sprintf("slot %d", int(s)))
			return
		}
		m.mu.Lock()
		v := m.vms[id]
		if v == nil || v.state != Starting || v.slot != s {
			m.mu.Unlock()
			return
		}
		if !m.clock.Now().Before(deadline) {
			m.failLocked(ctx, id, fmt.Errorf("loftd not ready after %s", m.readyTimeout))
			m.dispatchLocked(ctx)
			m.mu.Unlock()
			return
		}
		m.mu.Unlock()
		if err := clock.Wait(ctx, m.clock, m.pollEvery); err != nil {
			return
		}
	}
}

func (m *manager) stop(ctx context.Context, id tenant.ID, reason string) error {
	m.mu.Lock()
	v, ok := m.vms[id]
	if !ok {
		m.mu.Unlock()
		return nil
	}
	if v.state == Queued {
		m.queue = slices.DeleteFunc(m.queue, func(q tenant.ID) bool { return q == id })
		delete(m.vms, id)
		m.updateGaugeLocked()
		m.mu.Unlock()
		return nil
	}
	if !v.bound || v.stopping {
		delete(m.vms, id)
		m.mu.Unlock()
		return nil
	}
	v.stopping = true
	s := v.slot
	m.mu.Unlock()
	err := m.units.Stop(ctx, s.Unit())
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		v.stopping = false
		return err
	}
	m.releaseLocked(s)
	delete(m.vms, id)
	m.record(ctx, id, "stopped", reason)
	m.dispatchLocked(ctx)
	return nil
}

func (m *manager) sweep(ctx context.Context) {
	type check struct {
		id  tenant.ID
		s   addr.Slot
		key secret.Value
		vm  *vm
	}
	m.mu.Lock()
	var checks []check
	for id, v := range m.vms {
		if v.state == Running && !v.stopping {
			checks = append(checks, check{id, v.slot, v.key, v})
		}
	}
	m.mu.Unlock()
	now := m.clock.Now()
	for _, c := range checks {
		active, err := m.units.Active(ctx, c.s.Unit())
		if err == nil && !active {
			m.mu.Lock()
			if m.vms[c.id] == c.vm {
				m.releaseLocked(c.s)
				delete(m.vms, c.id)
			}
			m.mu.Unlock()
			m.record(ctx, c.id, "exited", "unit no longer active")
			continue
		}
		st, err := m.prober.Status(ctx, c.s, c.id, c.key)
		m.mu.Lock()
		last := max(st.LastInput, st.Desktop.LastInput)
		if err == nil && last > c.vm.lastAction.Unix() {
			c.vm.lastAction = time.Unix(last, 0)
		}
		idle := now.Sub(c.vm.lastAction) >= m.idleTimeout
		m.mu.Unlock()
		if err != nil || st.Busy || st.Desktop.Control || !idle {
			continue
		}
		if m.sessionControl != nil {
			m.backupBeforeIdleStop(ctx, c.id, c.vm)
			st, err = m.prober.Status(ctx, c.s, c.id, c.key)
			m.mu.Lock()
			last = max(st.LastInput, st.Desktop.LastInput)
			if err == nil && last > c.vm.lastAction.Unix() {
				c.vm.lastAction = time.Unix(last, 0)
			}
			idle = m.vms[c.id] == c.vm && !c.vm.stopping && m.clock.Now().Sub(c.vm.lastAction) >= m.idleTimeout
			m.mu.Unlock()
			if err != nil || st.Busy || st.Desktop.Control || !idle {
				continue
			}
		}
		if err := m.stop(ctx, c.id, "idle"); err != nil {
			m.log.Error("idle stop", "tenant", c.id, "err", err)
		}
	}
	m.mu.Lock()
	m.dispatchLocked(ctx)
	m.mu.Unlock()
}

func (m *manager) run(ctx context.Context, every time.Duration) {
	for {
		if err := clock.Wait(ctx, m.clock, every); err != nil {
			return
		}
		m.sweep(ctx)
	}
}
