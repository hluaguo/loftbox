import type { FetchLike } from "@loftbox/shared/api"
import { createAdminApi, type AgentRow, type AgentsView, type TenantRow, type AdminApi } from "../src/http.ts"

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
