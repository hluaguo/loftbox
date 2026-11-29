import { budget, relativeTime, spend, spendOfBudget, stateTone, stateWord, tenantLabel } from "../format.ts"
import type { AdminApi, TenantAction, TenantRow } from "../http.ts"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { Button } from "@loftbox/shared/ui/button"
import { Icon } from "@loftbox/shared/ui/icon"
import { StatusDot } from "@loftbox/shared/ui/badge"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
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
          <StatusDot tone={stateTone(props.tenant)} />
          {stateWord(props.tenant)}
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
      <Fact label="Spend">{spend(props.tenant.spentUsd)}</Fact>
      <Fact label="Budget">{budget(props.tenant.budgetUsd)}</Fact>
      <Fact label="Last seen" span muted={relativeTime(props.tenant.lastSeen) === "N/A"}>
        {relativeTime(props.tenant.lastSeen)}
      </Fact>
    </div>
  )
}

export function TenantsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [rows, setRows] = createSignal<readonly TenantRow[] | null>(null)
  const [loadError, setLoadError] = createSignal(false)
  const [openId, setOpenId] = createSignal<string | null>(null)
  const [confirming, setConfirming] = createSignal<Action | null>(null)
  const [pending, setPending] = createSignal(false)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const load = async () => {
    try {
      const list = await api.tenants()
      setRows(list)
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }
  void load()

  const selected = () => rows()?.find((row) => row.id === openId()) ?? null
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
    setPending(true)
    setActionError(null)
    try {
      if (action === "delete") await api.deleteTenant(tenant.id)
      else await api.tenantAction(tenant.id, action)
      setConfirming(null)
      await load()
      if (action === "delete") close()
    } catch {
      setActionError(`Couldn't ${actionWords[action]} ${tenantLabel(tenant)}.`)
    } finally {
      setPending(false)
    }
  }

  const columns: readonly Column<TenantRow>[] = [
    { key: "name", header: "Name", cell: (tenant) => tenantLabel(tenant) },
    { key: "provider", header: "Provider", cell: (tenant) => <span class="text-ink-muted">{tenant.provider || "–"}</span> },
    {
      key: "state",
      header: "State",
      cell: (tenant) => (
        <span class="inline-flex items-center gap-1.5">
          <StatusDot tone={stateTone(tenant)} />
          {stateWord(tenant)}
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
      cell: (tenant) => spendOfBudget(tenant.spentUsd, tenant.budgetUsd),
    },
  ]

  return (
    <Page title="Tenants">
      <Show
        when={!loadError()}
        fallback={<LoadFailure message="Couldn't load tenants." onRetry={() => void load()} />}
      >
        <Show when={rows()} fallback={<TableSkeleton label="Loading tenants…" columns={6} />}>
          {(list) => (
            <Show
              when={list().length > 0}
              fallback={<Empty icon="table" message="No tenants have signed in yet." />}
            >
              <DataTable
                label="Tenants"
                columns={columns}
                rows={list()}
                rowKey={(tenant) => tenant.id}
                openLabel={(tenant) => `Open ${tenantLabel(tenant)}`}
                onOpen={openTenant}
                openOnRowPress
              />
            </Show>
          )}
        </Show>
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
                          <div class="flex items-center gap-2">
                            <Button size="sm" variant="ghost" disabled={pending()} onClick={() => setConfirming(null)}>
                              Keep
                            </Button>
                            <Button
                              size="sm"
                              variant={confirming() === "delete" ? "danger" : "secondary"}
                              disabled={pending()}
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
                            <Button size="sm" variant="secondary" disabled={pending()} onClick={() => setConfirming("suspend")}>
                              Suspend
                            </Button>
                          }
                        >
                          <Button size="sm" variant="secondary" disabled={pending()} onClick={() => void run(tenant(), "resume")}>
                            Resume
                          </Button>
                        </Show>
                        <Button size="sm" variant="secondary" disabled={pending()} onClick={() => void run(tenant(), "stop")}>
                          Stop
                        </Button>
                        <Button size="sm" variant="ghost" disabled={pending()} onClick={() => setConfirming("delete")}>
                          Delete
                        </Button>
                      </div>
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
