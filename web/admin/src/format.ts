import type { TenantRow, TenantScope, VmState } from "./http.ts"

export type StateTone = "neutral" | "accent" | "success" | "warning" | "danger"

const spendFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const budgetFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 20,
})

const rateFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 20,
})

const dateFormat = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", year: "numeric" })

const dateTimeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" })

const tokenFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

export function spend(value: number): string {
  return spendFormat.format(value)
}

export function budget(value: number): string {
  return budgetFormat.format(value)
}

export function rate(value: number): string {
  const rendered = rateFormat.format(value)
  return value > 0 && rendered === "$0" ? `$${value}` : rendered
}

export function spendOfBudget(spent: number, limit: number): string {
  return `${spend(spent)} of ${budget(limit)}`
}

export function relativeTime(value: string, now = Date.now()): string {
  const at = Date.parse(value)
  if (!Number.isFinite(at) || at <= 0) return "N/A"
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return dateFormat.format(new Date(at))
}

export function dateTime(value: string): string {
  const at = Date.parse(value)
  if (!Number.isFinite(at) || at <= 0) return "N/A"
  return dateTimeFormat.format(new Date(at))
}

export function tokens(value: number): string {
  return tokenFormat.format(value)
}

export function latency(value: number): string {
  return `${value} ms`
}

export function tenantLabel(tenant: Pick<TenantRow, "name" | "email" | "id">): string {
  return tenant.name.trim() || tenant.email.trim() || tenant.id
}

const words: Record<VmState, string> = {
  stopped: "Stopped",
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  failed: "Failed",
}

const tones: Record<VmState, StateTone> = {
  stopped: "neutral",
  queued: "neutral",
  starting: "accent",
  running: "success",
  failed: "danger",
}

export function stateWord(tenant: Pick<TenantRow, "suspended" | "vm">): string {
  return tenant.suspended ? "Suspended" : words[tenant.vm.state]
}

export function stateTone(tenant: Pick<TenantRow, "suspended" | "vm">): StateTone {
  return tenant.suspended ? "warning" : tones[tenant.vm.state]
}

export function tenancyLabel(scope: TenantScope): string {
  if (scope === "all") return "All tenants"
  if (scope === "none") return "No tenants"
  return `${scope.length} ${scope.length === 1 ? "tenant" : "tenants"}`
}
