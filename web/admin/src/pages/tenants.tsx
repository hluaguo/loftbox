import { budget, relativeTime, spend, spendOfBudget, stateTone, stateWord, tenantLabel } from "../format.ts"
import type { AdminApi, TenantAction, TenantRow } from "../http.ts"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Icon } from "@loftbox/shared/ui/icon"
import { StatusDot } from "@loftbox/shared/ui/badge"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import { Input } from "@ui-sdk/solid/input"
import type { JSX } from "@solidjs/web"
import { cls } from "@loftbox/shared/ui/cls"
import { createSignal, Show, untrack } from "solid-js"

type Action = TenantAction | "delete"

const actionWords: Record<Action, string> = {
  suspend: "suspend",
  resume: "resume",
  stop: "stop",
  delete: "delete",
}

const states: readonly Choice[] = [
  { value: "all", label: "All states" },
  { value: "running", label: "Running" },
  { value: "starting", label: "Starting" },
  { value: "queued", label: "Queued" },
  { value: "stopped", label: "Stopped" },
  { value: "failed", label: "Failed" },
  { value: "suspended", label: "Suspended" },
]

const keyLabels: Record<TenantRow["keyStatus"], string> = {
  active: "Key active",
  disabled: "Key disabled",
  missing: "No gateway key",
  unavailable: "Gateway unavailable",
}

function Fact(props: { label: string; muted?: boolean; span?: boolean; children: JSX.Element }) {
  return (
    <div class={cls("flex flex-col gap-1 bg-surface p-3", props.span && "col-span-2")}>
      <div class={cls("text-sm font-medium tabular-nums", props.muted ? "text-ink-subtle" : "text-ink")}>{props.children}</div>
      <div class="text-xs text-ink-subtle">{props.label}</div>
    </div>
  )
}

export function TenantFacts(props: { tenant: TenantRow }) {
  const slot = () => (props.tenant.vm.slot === undefined ? "–" : String(props.tenant.vm.slot))
  return (
    <div class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line">
      <Fact label="VM">
        <span class="inline-flex items-center gap-1.5">
          <StatusDot tone={stateTone({ ...props.tenant, suspended: false })} />
          {stateWord({ ...props.tenant, suspended: false })}
        </span>
      </Fact>
      <Fact label="Slot" muted={props.tenant.vm.slot === undefined}>
        {slot()}
      </Fact>
      <Show when={props.tenant.vm.queuePosition}>
        {(position) => <Fact label="Queue position" span>{position()}</Fact>}
      </Show>
      <Show when={props.tenant.vm.reason}>
        {(reason) => <Fact label="VM status detail" span><span class="break-words text-xs font-normal">{reason()}</span></Fact>}
      </Show>
      <Fact label="Spend" muted={props.tenant.spentUsd === null}>{props.tenant.spentUsd === null ? "Unavailable" : spend(props.tenant.spentUsd)}</Fact>
      <Fact label="Budget" muted={props.tenant.budgetUsd === null}>{props.tenant.budgetUsd === null ? "Unavailable" : budget(props.tenant.budgetUsd)}</Fact>
      <Fact label="Gateway key" span muted={props.tenant.keyStatus !== "active"}>{keyLabels[props.tenant.keyStatus]}</Fact>
      <Fact label="Role">{props.tenant.role === "admin" ? "Admin" : "User"}</Fact>
      <Fact label="Access">{props.tenant.suspended ? "Suspended" : "Admitted"}</Fact>
      <Fact label="Last seen" span muted={relativeTime(props.tenant.lastSeen) === "N/A"}>
        {relativeTime(props.tenant.lastSeen)}
      </Fact>
      <Fact label="Tenant ID" span><span class="break-all font-mono text-xs">{props.tenant.id}</span></Fact>
    </div>
  )
}

export function TenantsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [rows, setRows] = createSignal<readonly TenantRow[] | null>(null)
  const [loadError, setLoadError] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [search, setSearch] = createSignal("")
  const [state, setState] = createSignal("all")
  const [openId, setOpenId] = createSignal<string | null>(null)
  const [confirming, setConfirming] = createSignal<Action | null>(null)
  const [pending, setPending] = createSignal(false)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const fetchRows = async () => {
    try {
      const list = await api.tenants()
      setRows(list)
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }
  const load = async () => {
    if (loading()) return
    setLoading(true)
    await fetchRows()
  }
  void fetchRows()

  const selected = () => rows()?.find((row) => row.id === openId()) ?? null
  const matching = () => {
    const query = search().trim().toLowerCase()
    return (rows() ?? []).filter((row) => {
      const matchesState = state() === "all" || state() === (row.suspended ? "suspended" : row.vm.state)
      return matchesState && [row.name, row.email, row.provider, row.id].some((value) => value.toLowerCase().includes(query))
    })
  }
  const close = () => {
    setOpenId(null)
    setConfirming(null)
    setActionError(null)
  }
  const openTenant = (tenant: TenantRow) => {
    setConfirming(null)
    setActionError(null)
    setOpenId(tenant.id)
  }

  const run = async (tenant: TenantRow, action: Action) => {
    if (pending() || loading()) return
    setPending(true)
    setActionError(null)
    try {
      if (action === "delete") {
        await api.deleteTenant(tenant.id)
        setRows((current) => current?.filter((row) => row.id !== tenant.id) ?? null)
      }
      else await api.tenantAction(tenant.id, action)
      if (openId() === tenant.id) {
        setConfirming(null)
        if (action === "delete") close()
      }
    } catch {
      if (openId() === tenant.id) {
        setConfirming(null)
        setActionError(action === "suspend" ? `Couldn't fully suspend ${tenantLabel(tenant)}. Check the VM and key status before retrying.` : `Couldn't ${actionWords[action]} ${tenantLabel(tenant)}.`)
      }
    } finally {
      await load()
      setPending(false)
    }
  }

  const columns: readonly Column<TenantRow>[] = [
    { key: "name", header: "Name", cell: (tenant) => (
      <span class="flex flex-col gap-0.5">
        <span>{tenantLabel(tenant)}</span>
        <Show when={tenant.email && tenant.email !== tenantLabel(tenant)}><span class="text-xs font-normal text-ink-muted">{tenant.email}</span></Show>
      </span>
    ) },
    { key: "provider", header: "Provider", cell: (tenant) => <span class="text-ink-muted">{tenant.provider || "–"}</span> },
    {
      key: "state",
      header: "State",
      cell: (tenant) => (
        <span class="flex flex-col gap-0.5">
          <span class="inline-flex items-center gap-1.5">
            <StatusDot tone={stateTone(tenant)} />
            {stateWord(tenant)}
          </span>
          <Show when={tenant.suspended && tenant.vm.state !== "stopped"}>
            <span class="text-xs text-ink-muted">VM: {stateWord({ ...tenant, suspended: false })}</span>
          </Show>
        </span>
      ),
    },
    {
      key: "slot",
      header: "Slot",
      align: "end",
      cell: (tenant) => <span class={tenant.vm.slot === undefined ? "text-ink-subtle" : undefined}>{tenant.vm.slot ?? "–"}</span>,
    },
    {
      key: "lastSeen",
      header: "Last seen",
      align: "end",
      cell: (tenant) => <span class="text-ink-muted">{relativeTime(tenant.lastSeen)}</span>,
    },
    {
      key: "spend",
      header: "Spend",
      align: "end",
      cell: (tenant) => tenant.spentUsd !== null && tenant.budgetUsd !== null ? (
          <span class="flex flex-col gap-0.5">
            {spendOfBudget(tenant.spentUsd, tenant.budgetUsd)}
            <Show when={tenant.keyStatus === "disabled"}><span class="text-xs text-ink-muted">Key disabled</span></Show>
          </span>
      ) : <span class="text-ink-muted">{keyLabels[tenant.keyStatus]}</span>,
    },
  ]

  return (
    <Page title="Tenants" action={<Button size="sm" variant="secondary" disabled={loading() || pending()} onClick={() => void load()}>Refresh</Button>}>
      <Show when={loadError()}>
        <div class="mb-3"><LoadFailure message={rows() ? "Couldn't refresh tenants. Showing the last loaded state." : "Couldn't load tenants."} onRetry={() => void load()} /></div>
      </Show>
      <Show when={rows()} fallback={<Show when={!loadError()}><TableSkeleton label="Loading tenants…" columns={6} /></Show>}>
          {(list) => (
            <>
              <div class="mb-4 flex flex-wrap items-center gap-2">
                <Input
                  aria-label="Search tenants"
                  placeholder="Search tenants…"
                  value={search()}
                  onValueChange={setSearch}
                  class="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 text-[13px] text-ink sm:flex-none sm:w-64"
                />
                <ChoiceSelect label="Tenant state" items={states} value={state()} onValueChange={setState} />
                <span class="text-xs text-ink-muted">{matching().length} of {list().length} tenants</span>
              </div>
              <Show when={matching().length > 0} fallback={<Empty icon="table" message={list().length === 0 ? "No tenants have signed in yet." : "No tenants match these filters."} />}>
                <DataTable
                  label="Tenants"
                  columns={columns}
                  rows={matching()}
                  rowKey={(tenant) => tenant.id}
                  openLabel={(tenant) => `Open ${tenantLabel(tenant)}`}
                  onOpen={openTenant}
                  openOnRowPress
                />
              </Show>
            </>
          )}
      </Show>

      <Drawer
        side="end"
        open={selected() !== null}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DrawerBackdrop class="bg-scrim" />
        <DrawerContent class="flex h-full w-[min(92vw,26rem)] flex-col bg-raised shadow-pop">
          <Show when={selected()}>
            {(tenant) => (
              <>
                <div class="flex items-start gap-3 border-b border-line px-5 py-4">
                  <div class="min-w-0 flex-1">
                    <DrawerTitle class="truncate text-base font-semibold text-ink">{tenantLabel(tenant())}</DrawerTitle>
                    <div class="truncate text-xs text-ink-subtle">{tenant().email}</div>
                  </div>
                  <DrawerClose
                    aria-label={`Close ${tenantLabel(tenant())}`}
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-lg"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
                  <div class="flex items-center justify-end">
                    <Button size="sm" variant="secondary" aria-label="Refresh tenant" disabled={loading() || pending()} onClick={() => void load()}>Refresh</Button>
                  </div>
                  <Show when={loadError()}><RowError message="Couldn't refresh this tenant. Showing the last loaded state." /></Show>
                  <TenantFacts tenant={tenant()} />
                  <section aria-label="Actions" class="flex flex-col gap-3">
                    <Show
                      when={confirming() === null}
                      fallback={
                        <div class="flex flex-col gap-3">
                          <p class="text-[13px] text-ink">
                            {confirming() === "delete"
                              ? `Delete ${tenantLabel(tenant())} and its data?`
                              : `Suspend ${tenantLabel(tenant())}?`}
                          </p>
                          <p class="text-xs text-ink-muted">{confirming() === "delete" ? "Files and task history will be permanently removed. If admitted again, this person can create a new workspace." : "Stops the workspace, signs this person out and blocks access while keeping their data."}</p>
                          <div class="flex items-center gap-2">
                            <Button size="sm" variant="ghost" disabled={pending() || loading()} onClick={() => setConfirming(null)}>
                              Keep
                            </Button>
                            <Button
                              size="sm"
                              variant={confirming() === "delete" ? "danger" : "secondary"}
                              disabled={pending() || loading()}
                              onClick={() => void run(tenant(), confirming() === "delete" ? "delete" : "suspend")}
                            >
                              {confirming() === "delete" ? "Delete" : "Suspend"}
                            </Button>
                          </div>
                        </div>
                      }
                    >
                      <div class="flex flex-wrap items-center gap-2">
                        <Show
                          when={tenant().suspended}
                          fallback={
                            <Button size="sm" variant="secondary" disabled={pending() || loading()} onClick={() => setConfirming("suspend")}>
                              Suspend
                            </Button>
                          }
                        >
                          <Button size="sm" variant="secondary" disabled={pending() || loading()} onClick={() => void run(tenant(), "resume")}>
                            Resume
                          </Button>
                          <Show when={tenant().keyStatus !== "disabled" || tenant().vm.state !== "stopped"}>
                            <Button size="sm" variant="secondary" disabled={pending() || loading()} onClick={() => void run(tenant(), "suspend")}>Retry suspend</Button>
                          </Show>
                        </Show>
                        <Button size="sm" variant="secondary" disabled={pending() || loading()} onClick={() => void run(tenant(), "stop")}>
                          Stop
                        </Button>
                        <Button size="sm" variant="ghost" disabled={pending() || loading()} onClick={() => setConfirming("delete")}>
                          Delete
                        </Button>
                      </div>
                      <p class="text-xs text-ink-muted">Stopping a workspace interrupts running tasks but keeps its files. Use Suspend to block access.</p>
                    </Show>
                    <Show when={actionError()}>{(message) => <RowError message={message()} />}</Show>
                  </section>
                </div>
              </>
            )}
          </Show>
        </DrawerContent>
      </Drawer>
    </Page>
  )
}
