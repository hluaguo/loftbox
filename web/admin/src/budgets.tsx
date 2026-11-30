import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import type { JSX } from "@solidjs/web"
import { createSignal, Show } from "solid-js"
import { InlineAmount } from "./edit.tsx"
import { budget, dateTime, spend } from "./format.ts"
import type { GatewayDefaults, GatewayKey, KeyPatch } from "./http.ts"
import { Empty, RowError } from "./page.tsx"
import { DataTable, type Column } from "./table.tsx"

const periods: readonly Choice[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "never", label: "Never" },
]

function hourlyLimit(value: number): string {
  return value === 0 ? "Off" : budget(value)
}

export function BudgetFact(props: { label: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-0.5 bg-surface p-3">
      <div class="text-sm font-medium tabular-nums text-ink">{props.children}</div>
      <div class="text-xs text-ink-subtle">{props.label}</div>
    </div>
  )
}

export function BudgetDefaults(props: {
  value: GatewayDefaults
  onSave: (patch: Partial<GatewayDefaults>) => Promise<void>
}) {
  const [draft, setDraft] = createSignal<string | null>(null)
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const selection = () => draft() ?? props.value.budgetReset
  const savePeriod = async () => {
    const period = selection()
    if (pending() || period === props.value.budgetReset) return
    setPending(true)
    setFailed(false)
    try {
      await props.onSave({ budgetReset: period })
      setDraft(null)
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <div class="flex flex-col gap-3">
      <p class="text-xs text-ink-muted">The budget, hourly limit and request limit below apply to new tenants. Set existing limits in Tenant budgets.</p>
      <div class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3">
        <BudgetFact label="Default budget">
          <InlineAmount label="Default budget" value={props.value.budgetUsd} format={budget} errorLabel="Couldn't save the default budget." size="sm" onSave={(value) => props.onSave({ budgetUsd: value })} />
        </BudgetFact>
        <BudgetFact label="Default hourly limit">
          <InlineAmount label="Default hourly limit" value={props.value.hourlyLimitUsd ?? 0} format={hourlyLimit} errorLabel="Couldn't save the default hourly limit." size="sm" onSave={(value) => props.onSave({ hourlyLimitUsd: value })} />
        </BudgetFact>
        <BudgetFact label="Default requests per minute">
          <InlineAmount label="Default requests per minute" value={props.value.rpm} min={1} integer format={String} errorLabel="Couldn't save the default request limit." size="sm" onSave={(value) => props.onSave({ rpm: value })} />
        </BudgetFact>
      </div>
      <p class="text-xs text-ink-muted">A zero budget blocks model requests; a zero hourly limit turns off the additional hourly cap.</p>
      <div class="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3">
        <h3 class="text-sm font-medium text-ink">Budget reset period</h3>
        <p class="text-xs text-ink-muted">Applies to every tenant's gateway budget on UTC calendar boundaries. Choosing a period whose start is later than the recorded period resets spend.</p>
        <div class="flex flex-wrap items-center gap-2">
          <ChoiceSelect label="Budget reset period" items={periods} value={selection()} disabled={pending()} onValueChange={(value) => { setDraft(value); setFailed(false) }} />
          <Button size="sm" variant="secondary" disabled={pending() || selection() === props.value.budgetReset} onClick={() => void savePeriod()}>Save reset period</Button>
        </div>
        <Show when={failed()}><RowError message="Couldn't save the budget reset period." /></Show>
      </div>
    </div>
  )
}

export function TenantBudgets(props: {
  keys: readonly GatewayKey[]
  tenantName: (id: string) => string
  onSave: (tenant: string, patch: KeyPatch) => Promise<void>
  refreshError: boolean
}) {
  const columns: readonly Column<GatewayKey>[] = [
    { key: "tenant", header: "Tenant", cell: (key) => (
      <div class="flex flex-col gap-0.5">
        <span>{props.tenantName(key.tenant)}</span>
        <Show when={key.disabled}><span class="text-xs text-ink-muted">Key disabled</span></Show>
      </div>
    ) },
    { key: "spent", header: "Spend", align: "end", cell: (key) => spend(key.spentUsd) },
    { key: "period", header: "Period start", cell: (key) => <span class="text-xs text-ink-muted">{dateTime(key.periodStart)}</span> },
    { key: "budget", header: "Budget", align: "end", cell: (key) => (
      <InlineAmount label={`Budget for ${props.tenantName(key.tenant)}`} value={key.budgetUsd} format={budget} align="end" errorLabel={`Couldn't save the budget for ${props.tenantName(key.tenant)}.`} onSave={(value) => props.onSave(key.tenant, { budgetUsd: value })} />
    ) },
    { key: "hourly", header: "Hourly limit", align: "end", cell: (key) => (
      <InlineAmount label={`Hourly limit for ${props.tenantName(key.tenant)}`} value={key.hourlyLimitUsd} format={hourlyLimit} align="end" errorLabel={`Couldn't save the hourly limit for ${props.tenantName(key.tenant)}.`} onSave={(value) => props.onSave(key.tenant, { hourlyLimitUsd: value })} />
    ) },
    { key: "rpm", header: "RPM", align: "end", cell: (key) => (
      <InlineAmount label={`Requests per minute for ${props.tenantName(key.tenant)}`} value={key.rpm} min={1} integer format={String} align="end" errorLabel={`Couldn't save the requests per minute for ${props.tenantName(key.tenant)}.`} onSave={(value) => props.onSave(key.tenant, { rpm: value })} />
    ) },
  ]
  return (
    <section id="tenant-budgets" aria-label="Tenant budgets" class="mb-6 flex scroll-mt-16 flex-col gap-3">
      <h2 class="text-base font-semibold text-ink">Tenant budgets</h2>
      <Show when={props.refreshError}><RowError message="The reset period was saved, but tenant spend couldn't be refreshed. Reload the page to see current spend." /></Show>
      <Show when={props.keys.length > 0} fallback={<Empty icon="table" message="No tenant has a gateway key yet." />}>
        <DataTable label="Tenant budgets" columns={columns} rows={props.keys} rowKey={(key) => key.tenant} />
      </Show>
    </section>
  )
}
