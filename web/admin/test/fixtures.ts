import type { FetchLike } from "@loftbox/shared/api"
import {
  createAdminApi,
  type AdminApi,
  type AgentRow,
  type AgentsView,
  type EgressAuditLine,
  type EgressPolicy,
  type GatewayDefaults,
  type GatewayKey,
  type GatewayModel,
  type GatewayRequest,
  type TenantRow,
  type VmEvent,
} from "../src/http.ts"

export type RequestRecord = {
  readonly url: string
  readonly method: string
  readonly body: string | null
}

export type Reply = {
  readonly status?: number
  readonly body?: unknown
}

export type Server = {
  readonly api: AdminApi
  readonly calls: readonly RequestRecord[]
}

export function createServer(reply: (request: RequestRecord) => Reply): Server {
  const calls: RequestRecord[] = []
  const transport: FetchLike = async (url, init) => {
    const request = {
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    }
    calls.push(request)
    const result = reply(request)
    return new Response(result.body === undefined ? null : JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { "Content-Type": "application/json" },
    })
  }
  return { api: createAdminApi({ fetch: transport }), calls }
}

const recent = new Date(Date.now() - 3 * 86_400_000).toISOString()

export function tenant(overrides: Partial<TenantRow> = {}): TenantRow {
  return {
    id: "acme",
    issuer: "https://issuer.test",
    provider: "Google",
    email: "acme@corp.test",
    name: "acme",
    role: "admin",
    suspended: false,
    created: "2026-01-01T00:00:00Z",
    lastSeen: recent,
    vm: { state: "running", slot: 2, since: "2026-01-01T00:00:00Z" },
    spentUsd: 3.1,
    budgetUsd: 10,
    keyActive: true,
    keyStatus: "active",
    ...overrides,
  }
}

export function agent(overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    name: "loft",
    label: "Loft",
    policy: { tenants: "all", signIn: "gateway" },
    overrides: [],
    ...overrides,
  }
}

export function agentsView(agents: readonly AgentRow[]): AgentsView {
  return { defaultAgent: "loft", agents: [...agents] }
}

export function gatewayModel(overrides: Partial<GatewayModel> = {}): GatewayModel {
  return {
    id: "claude-sonnet-4",
    provider: "Anthropic",
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    contextWindow: 200_000,
    maxTokens: 8_192,
    ...overrides,
  }
}

export function gatewayDefaults(overrides: Partial<GatewayDefaults> = {}): GatewayDefaults {
  return { models: ["claude-sonnet-4"], budgetUsd: 10, budgetReset: "monthly", rpm: 60, ...overrides }
}

export function gatewayKey(overrides: Partial<GatewayKey> = {}): GatewayKey {
  return {
    tenant: "acme",
    allowedModels: [],
    allowedHostedTools: [],
    budgetUsd: 10,
    hourlyLimitUsd: 0,
    spentUsd: 3.1,
    periodStart: "2026-01-01T00:00:00Z",
    rpm: 60,
    disabled: false,
    ...overrides,
  }
}

export function egressPolicy(overrides: Partial<EgressPolicy> = {}): EgressPolicy {
  return { mode: "denylist", rules: [], providerHosts: ["api.anthropic.com"], ...overrides }
}

export function gatewayRequest(overrides: Partial<GatewayRequest> = {}): GatewayRequest {
  return {
    id: "req-1",
    ts: new Date(Date.now() - 60_000).toISOString(),
    tenant: "acme",
    model: "claude-sonnet-4",
    provider: "Anthropic",
    tokens_in: 1200,
    tokens_out: 300,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    cost_usd: 0.01,
    latency_ms: 420,
    status: 200,
    ...overrides,
  }
}

export function egressLine(overrides: Partial<EgressAuditLine> = {}): EgressAuditLine {
  return {
    ts: new Date(Date.now() - 120_000).toISOString(),
    tenant: "acme",
    identity: "loft",
    method: "CONNECT",
    host: "api.example.com",
    port: 443,
    action: "allow",
    bytes_up: 5,
    bytes_down: 64,
    ...overrides,
  }
}

export function vmEvent(overrides: Partial<VmEvent> = {}): VmEvent {
  return {
    ts: new Date(Date.now() - 180_000).toISOString(),
    tenant: "acme",
    kind: "started",
    detail: "slot 2",
    ...overrides,
  }
}
