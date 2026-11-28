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
  spentUsd: number
  budgetUsd: number
  keyActive: boolean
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

export type OverrideBody = {
  enabled: boolean
  signIn: SignInMode
}

function encoded(value: string): string {
  return encodeURIComponent(value)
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
  }
}

export type AdminApi = ReturnType<typeof createAdminApi>
