import { request, requestJson, type ApiOptions } from "@loftbox/shared/api"

export type VmState = "stopped" | "queued" | "starting" | "running" | "failed"

export type VmView = {
  state: VmState
  slot?: number
  since?: string
  reason?: string
  queuePosition?: number
}

export type TenantRow = {
  id: string
  issuer: string
  provider: string
  email: string
  name: string
  role: "admin" | "user"
  suspended: boolean
  created: string
  lastSeen: string
  vm: VmView
  spentUsd: number | null
  budgetUsd: number | null
  keyActive: boolean
  keyStatus: "active" | "disabled" | "missing" | "unavailable"
}

export type SignInMode = "gateway" | "user"

export type TenantScope = "all" | "none" | readonly string[]

export type AgentPolicy = {
  tenants: TenantScope
  signIn: SignInMode
}

export type AgentOverride = {
  tenant: string
  enabled?: boolean
  signIn?: SignInMode
}

export type AgentRow = {
  name: string
  label: string
  signInHosts?: readonly string[]
  policy: AgentPolicy
  overrides: AgentOverride[]
}

export type AgentsView = {
  defaultAgent: string
  agents: AgentRow[]
}

export type AdminMe = {
  tenant: string
  email: string
  name: string
  role: "admin" | "user"
}

export type TenantAction = "suspend" | "resume" | "stop"

export type SessionHistory = "captured" | "pending" | "unreadable"

export type AgentSession = {
  id: string
  agent: string
  created: string
  updated: string
  busy: boolean
  awaitingApproval: boolean
  history: SessionHistory
}

export type SessionCoverage = {
  agent: string
  state: "listed" | "not-checked" | "unsupported" | "locked" | "sign-in" | "unavailable"
}

export type SessionInventory = {
  sessions: AgentSession[]
  agents: SessionCoverage[]
}

export type SessionBackup = {
  id: string
  storedAt: string
  bytes: number
  manifest?: {
    version: number
    tenant: string
    capturedAt: string
    agents: SessionCoverage[]
    sessions: (AgentSession & { bytes: number; sha256?: string })[]
  }
}

export type AgentSessionsView = {
  vm: VmView
  inventory?: SessionInventory
  backups: SessionBackup[]
}

export type OverrideBody = {
  enabled?: boolean
  signIn?: SignInMode
}

export type PriceRates = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type PriceTier = PriceRates & { inputTokensAbove: number }

export type ModelPrice = PriceRates & { tiers?: PriceTier[] }

export type GatewayModel = {
  id: string
  name?: string
  description?: string
  provider: string
  api: string
  baseUrl: string
  cost?: ModelPrice
  contextWindow: number
  maxTokens: number
}

export type GatewayDefaults = {
  models: string[]
  allowedHostedTools?: string[]
  budgetUsd: number
  hourlyLimitUsd?: number
  budgetReset: string
  rpm: number
}

export type HostedToolPrices = Record<string, number>

export type GatewayKey = {
  tenant: string
  allowedModels: string[]
  allowedHostedTools: string[]
  budgetUsd: number
  hourlyLimitUsd: number
  spentUsd: number
  periodStart: string
  rpm: number
  disabled: boolean
}

export type KeyPatch = {
  allowedModels?: string[]
  allowedHostedTools?: string[]
  budgetUsd?: number
  hourlyLimitUsd?: number
  rpm?: number
  disabled?: boolean
}

export type EgressMode = "denylist" | "allowlist"

export type EgressRule = {
  host: string
  action: "allow" | "deny"
  agent?: string
}

export type EgressPolicy = {
  mode: EgressMode
  rules: EgressRule[]
  providerHosts: string[]
}

export type GatewayRequest = {
  id: string
  ts: string
  tenant: string
  model: string
  provider: string
  tokens_in: number
  tokens_out: number
  tokens_cache_read: number
  tokens_cache_write: number
  cost_usd: number
  latency_ms: number
  status: number
}

export type EgressAuditLine = {
  ts: string
  tenant: string
  identity: string
  method: string
  host: string
  port: number
  action: string
  reason?: string
  bytes_up: number
  bytes_down: number
}

export type VmEvent = {
  ts: string
  tenant: string
  kind: string
  detail: string
}

function encoded(value: string): string {
  return encodeURIComponent(value)
}

function activityQuery(since?: number, limit?: number, tenant?: string): string {
  const query = new URLSearchParams()
  if (since !== undefined) query.set("since", String(since))
  if (limit !== undefined) query.set("limit", String(limit))
  if (tenant) query.set("tenant", tenant)
  return query.size === 0 ? "" : `?${query}`
}

export function createAdminApi(options?: ApiOptions) {
  return {
    me: () => requestJson<AdminMe>("/api/me", {}, options),
    tenants: () => requestJson<TenantRow[]>("/api/admin/tenants", {}, options),
    tenantAction: (id: string, action: TenantAction) =>
      requestJson<VmView>(`/api/admin/tenants/${encoded(id)}/${action}`, { method: "POST" }, options),
    deleteTenant: async (id: string) => {
      await request(`/api/admin/tenants/${encoded(id)}`, { method: "DELETE" }, options)
    },
    agentSessions: (tenant: string) => requestJson<AgentSessionsView>(`/api/admin/agent-sessions/${encoded(tenant)}`, {}, options),
    backupSessions: (tenant: string) => requestJson<SessionBackup>(`/api/admin/agent-sessions/${encoded(tenant)}/backup`, { method: "POST", timeoutMs: 330_000 }, options),
    cancelSession: async (tenant: string, id: string) => {
      await request(`/api/admin/agent-sessions/${encoded(tenant)}/${encoded(id)}/cancel`, { method: "POST" }, options)
    },
    sessionBackupLink: (tenant: string, id: string) => requestJson<{ url: string }>(`/api/admin/agent-sessions/${encoded(tenant)}/backup/${encoded(id)}/download`, { method: "POST" }, options),
    agents: () => requestJson<AgentsView>("/api/admin/agents", {}, options),
    saveAgent: (name: string, policy: AgentPolicy) =>
      requestJson<AgentRow>(
        `/api/admin/agents/${encoded(name)}`,
        { method: "PUT", body: JSON.stringify(policy) },
        options,
      ),
    addOverride: (name: string, tenant: string, body: OverrideBody) =>
      requestJson<AgentRow>(
        `/api/admin/agents/${encoded(name)}/tenants/${encoded(tenant)}`,
        { method: "PUT", body: JSON.stringify(body) },
        options,
      ),
    removeOverride: async (name: string, tenant: string) => {
      await request(`/api/admin/agents/${encoded(name)}/tenants/${encoded(tenant)}`, { method: "DELETE" }, options)
    },
    gatewayModels: () => requestJson<GatewayModel[]>("/api/admin/gateway/models", {}, options),
    gatewayDefaults: () => requestJson<GatewayDefaults>("/api/admin/gateway/defaults", {}, options),
    saveGatewayDefaults: (defaults: GatewayDefaults) =>
      requestJson<GatewayDefaults>(
        "/api/admin/gateway/defaults",
        { method: "PUT", body: JSON.stringify(defaults) },
        options,
      ),
    hostedTools: () => requestJson<HostedToolPrices>("/api/admin/gateway/hosted-tools", {}, options),
    saveHostedTool: (tool: string, priceUsd: number) =>
      requestJson<{ tool: string; priceUsd: number }>(
        `/api/admin/gateway/hosted-tools/${encoded(tool)}`,
        { method: "PUT", body: JSON.stringify({ priceUsd }) },
        options,
      ),
    saveModel: (model: GatewayModel) =>
      requestJson<GatewayModel>(
        `/api/admin/gateway/prices/${encoded(model.id)}`,
        { method: "PUT", body: JSON.stringify(model) },
        options,
      ),
    keys: () => requestJson<GatewayKey[]>("/api/admin/gateway/keys", {}, options),
    patchKey: (tenant: string, body: KeyPatch) =>
      requestJson<GatewayKey>(
        `/api/admin/gateway/keys/${encoded(tenant)}`,
        { method: "PATCH", body: JSON.stringify(body) },
        options,
      ),
    egress: () => requestJson<EgressPolicy>("/api/admin/gateway/egress", {}, options),
    saveEgress: (policy: Pick<EgressPolicy, "mode" | "rules">) =>
      requestJson<Pick<EgressPolicy, "mode" | "rules">>(
        "/api/admin/gateway/egress",
        { method: "PUT", body: JSON.stringify(policy) },
        options,
      ),
    requests: (since?: number, limit?: number, tenant?: string) =>
      requestJson<GatewayRequest[]>(`/api/admin/gateway/requests${activityQuery(since, limit, tenant)}`, {}, options),
    egressAudit: (since?: number, limit?: number, tenant?: string) =>
      requestJson<EgressAuditLine[]>(`/api/admin/egress-audit${activityQuery(since, limit, tenant)}`, {}, options),
    events: (since?: number, limit?: number, tenant?: string) => requestJson<VmEvent[]>(`/api/admin/events${activityQuery(since, limit, tenant)}`, {}, options),
    deletePrice: async (model: string) => {
      await request(`/api/admin/gateway/prices/${encoded(model)}`, { method: "DELETE" }, options)
    },
    deleteHostedTool: async (tool: string) => {
      await request(`/api/admin/gateway/hosted-tools/${encoded(tool)}`, { method: "DELETE" }, options)
    },
  }
}

export type AdminApi = ReturnType<typeof createAdminApi>
