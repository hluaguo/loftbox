import { dateTime, relativeTime, spend, tenantLabel } from "../format.ts"
import type { AdminApi, EgressAuditLine, GatewayRequest, TenantRow, VmEvent } from "../http.ts"
import { Empty, LoadFailure, Page } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Button } from "@loftbox/shared/ui/button"
import { Segmented, type Segment } from "@loftbox/shared/ui/segmented"
import { Icon } from "@loftbox/shared/ui/icon"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import { createSignal, Show, untrack } from "solid-js"

type Kind = "requests" | "egress" | "events"
type LoadStatus = "loading" | "loaded" | "error"

const initialLimits: Record<Kind, number> = { requests: 100, egress: 200, events: 500 }
const maximumLimits: Record<Kind, number> = { requests: 1000, egress: 5000, events: 5000 }

type Entry =
  | { readonly kind: "requests"; readonly record: GatewayRequest }
  | { readonly kind: "egress"; readonly record: EgressAuditLine }
  | { readonly kind: "events"; readonly record: VmEvent }

const kinds: readonly Segment[] = [
  { value: "requests", label: "Requests" },
  { value: "egress", label: "Egress" },
  { value: "events", label: "VM events" },
]

const ranges: readonly Choice[] = [
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "all", label: "All time" },
]

const rangeMs: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 }

function sinceFor(value: string): number | undefined {
  const span = rangeMs[value]
  return span === undefined ? undefined : Math.floor((Date.now() - span) / 1000)
}

const rangeWords: Record<string, string> = {
  "1h": "the last hour",
  "24h": "the last 24 hours",
  "7d": "the last 7 days",
}

function entryTitle(entry: Entry): string {
  if (entry.kind === "requests") return entry.record.model
  if (entry.kind === "egress") return entry.record.host
  return entry.record.kind
}

function tenantOf(entry: Entry): string {
  return entry.record.tenant
}

function TenantIdentity(props: { id: string; tenant?: TenantRow }) {
  return (
    <span class="flex flex-col gap-0.5 text-ink-muted">
      <span>{props.tenant ? tenantLabel(props.tenant) : props.id || "Unknown tenant"}</span>
      <Show when={props.tenant && props.tenant.email !== tenantLabel(props.tenant)}>
        <span class="text-xs text-ink-subtle">{props.tenant?.email}</span>
      </Show>
    </span>
  )
}

export function ActivityPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [requests, setRequests] = createSignal<readonly GatewayRequest[]>([])
  const [audit, setAudit] = createSignal<readonly EgressAuditLine[]>([])
  const [events, setEvents] = createSignal<readonly VmEvent[]>([])
  const [status, setStatus] = createSignal<Record<Kind, LoadStatus>>({ requests: "loading", egress: "loading", events: "loading" })
  const [limits, setLimits] = createSignal(initialLimits)
  const [kind, setKind] = createSignal<Kind>("requests")
  const [range, setRange] = createSignal("24h")
  const [tenantFilter, setTenantFilter] = createSignal("")
  const [tenants, setTenants] = createSignal<readonly TenantRow[]>([])
  const [seenTenants, setSeenTenants] = createSignal<readonly string[]>([])
  const [directoryError, setDirectoryError] = createSignal(false)
  const [selected, setSelected] = createSignal<Entry | null>(null)

  let generation = 0
  let since = sinceFor("24h")

  const tenantFor = (id: string) => tenants().find((row) => row.id === id)
  const tenantDescription = (id: string) => {
    const row = tenantFor(id)
    if (!row) return id || "Unknown tenant"
    const name = tenantLabel(row)
    return row.email && row.email !== name ? `${name} · ${row.email}` : name
  }

  const tenantItems = (): readonly Choice[] => {
    const ids = [...new Set([...tenants().map((row) => row.id), ...seenTenants(), tenantFilter()].filter(Boolean))]
    return [{ value: "", label: "All tenants" }, ...ids.map((id) => ({ value: id, label: tenantDescription(id) }))]
  }

  const remember = (records: readonly { tenant: string }[]) => setSeenTenants((current) => [...new Set([...current, ...records.map((row) => row.tenant).filter(Boolean)])])

  const loadDirectory = async () => {
    try {
      setTenants(await api.tenants())
      setDirectoryError(false)
    } catch {
      setDirectoryError(true)
    }
  }

  const loadKind = async (which: Kind, current: number, start: number | undefined, limit: number, tenant: string, markLoading = true) => {
    if (markLoading) setStatus((previous) => ({ ...previous, [which]: "loading" }))
    const requested = limit === initialLimits[which] ? undefined : limit
    try {
      if (which === "requests") {
        const list = await api.requests(start, requested, tenant || undefined)
        if (current !== generation) return
        setRequests(list)
        remember(list)
      } else if (which === "egress") {
        const list = await api.egressAudit(start, requested, tenant || undefined)
        if (current !== generation) return
        setAudit(list)
        remember(list)
      } else {
        const list = await api.events(start, requested, tenant || undefined)
        if (current !== generation) return
        setEvents(list)
        remember(list)
      }
      if (current !== generation) return
      setStatus((previous) => ({ ...previous, [which]: "loaded" }))
    } catch {
      if (current !== generation) return
      setStatus((previous) => ({ ...previous, [which]: "error" }))
    }
  }

  const load = (value: string, tenant: string, resetLimits: boolean) => {
    const current = ++generation
    since = sinceFor(value)
    const nextLimits = resetLimits ? initialLimits : limits()
    setLimits(nextLimits)
    setRequests([])
    setAudit([])
    setEvents([])
    void loadKind("requests", current, since, nextLimits.requests, tenant)
    void loadKind("egress", current, since, nextLimits.egress, tenant)
    void loadKind("events", current, since, nextLimits.events, tenant)
  }
  void loadDirectory()
  void loadKind("requests", generation, since, initialLimits.requests, "", false)
  void loadKind("egress", generation, since, initialLimits.egress, "", false)
  void loadKind("events", generation, since, initialLimits.events, "", false)

  const count = () => kind() === "requests" ? requests().length : kind() === "egress" ? audit().length : events().length
  const limit = () => limits()[kind()]
  const possiblyMore = () => count() >= limit()
  const loadOlder = () => {
    const which = kind()
    if (status()[which] !== "loaded") return
    const next = Math.min(limit() * 2, maximumLimits[which])
    setLimits((previous) => ({ ...previous, [which]: next }))
    void loadKind(which, generation, since, next, tenantFilter())
  }

  const chooseRange = (value: string) => {
    setRange(value)
    setSelected(null)
    load(value, tenantFilter(), true)
  }

  const chooseTenant = (value: string) => {
    setTenantFilter(value)
    setSelected(null)
    load(range(), value, true)
  }

  const refresh = () => {
    setSelected(null)
    void loadDirectory()
    load(range(), tenantFilter(), false)
  }

  const emptyMessage = () => {
    const subject = kind() === "requests" ? "No requests" : kind() === "egress" ? "No egress decisions" : "No VM events"
    return range() === "all" ? `${subject} yet.` : `${subject} in ${rangeWords[range()]}.`
  }

  const open = (entry: Entry) => {
    setSelected(entry)
  }

  const close = () => setSelected(null)

  const requestColumns: readonly Column<GatewayRequest>[] = [
    { key: "model", header: "Model", cell: (row) => row.model },
    {
      key: "ts",
      header: "Time",
      cell: (row) => <span class="text-ink-muted">{relativeTime(row.ts)}</span>,
    },
    { key: "tenant", header: "Tenant", cell: (row) => <TenantIdentity id={row.tenant} tenant={tenantFor(row.tenant)} /> },
    { key: "status", header: "Status", align: "end", cell: (row) => <span class="text-ink-muted">{row.status}</span> },
    { key: "cost", header: "Spend", align: "end", cell: (row) => spend(row.cost_usd) },
  ]

  const auditColumns: readonly Column<EgressAuditLine>[] = [
    { key: "host", header: "Host", cell: (row) => row.host },
    {
      key: "ts",
      header: "Time",
      cell: (row) => <span class="text-ink-muted">{relativeTime(row.ts)}</span>,
    },
    { key: "tenant", header: "Tenant", cell: (row) => <TenantIdentity id={row.tenant} tenant={tenantFor(row.tenant)} /> },
    { key: "identity", header: "Identity", cell: (row) => <span class="text-ink-muted">{row.identity}</span> },
    { key: "action", header: "Action", align: "end", cell: (row) => <span class="text-ink-muted">{row.action}</span> },
    { key: "reason", header: "Reason", cell: (row) => <span class="text-ink-muted">{row.reason || "–"}</span> },
  ]

  const eventColumns: readonly Column<VmEvent>[] = [
    { key: "kind", header: "Event", cell: (row) => row.kind },
    {
      key: "ts",
      header: "Time",
      cell: (row) => <span class="text-ink-muted">{relativeTime(row.ts)}</span>,
    },
    { key: "tenant", header: "Tenant", cell: (row) => <TenantIdentity id={row.tenant} tenant={tenantFor(row.tenant)} /> },
    {
      key: "detail",
      header: "Detail",
      cell: (row) => <span class="inline-block max-w-[22rem] truncate align-bottom text-ink-muted">{row.detail || "–"}</span>,
    },
  ]

  return (
    <Page title="Activity" action={<Button size="sm" variant="secondary" aria-label="Refresh activity" disabled={status()[kind()] === "loading"} onClick={refresh}>Refresh</Button>}>
          <div class="mb-4 flex flex-wrap items-center gap-2">
            <Segmented
              label="Activity kind"
              items={kinds}
              value={kind()}
              density="md"
              onValueChange={(value) => {
                if (value === "requests" || value === "egress" || value === "events") setKind(value)
              }}
            />
            <ChoiceSelect label="Time range" items={ranges} value={range()} onValueChange={chooseRange} />
            <ChoiceSelect label="Activity tenant" items={tenantItems()} value={tenantFilter()} onValueChange={chooseTenant} />
          </div>
      <Show when={directoryError()}><p class="mb-3 text-xs text-ink-muted">{tenants().length > 0 ? "Couldn't refresh tenant names. Showing the last known identities." : "Couldn't load tenant names. Activity is still available by tenant ID."}</p></Show>
      <Show when={status()[kind()] !== "error"} fallback={<LoadFailure message="Couldn't load activity." onRetry={() => void loadKind(kind(), generation, since, limit(), tenantFilter())} />}>
        <Show when={status()[kind()] === "loaded"} fallback={<TableSkeleton label="Loading activity…" columns={5} />}>
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <p>
              Showing the latest {count().toLocaleString("en-US")} available records in the selected range.
              <Show when={possiblyMore()}> {limit() === maximumLimits[kind()] ? `Limited to ${limit().toLocaleString("en-US")} records.` : "Older records may be available."}</Show>
              <Show when={kind() === "egress"}> Egress history includes only the last 4 MiB of the audit log.</Show>
              <Show when={range() === "all" && kind() !== "egress"}> Only retained records are available.</Show>
            </p>
            <Show when={possiblyMore() && limit() < maximumLimits[kind()]}>
              <Button size="sm" variant="secondary" onClick={loadOlder}>Load older records</Button>
            </Show>
          </div>
          <Show
            when={
              kind() === "requests"
                ? requests().length > 0
                : kind() === "egress"
                  ? audit().length > 0
                  : events().length > 0
            }
            fallback={<Empty icon="listChecks" message={emptyMessage()} />}
          >
            <Show when={kind() === "requests"}>
              <DataTable
                label="Requests"
                columns={requestColumns}
                rows={requests()}
                rowKey={(row) => row.id}
                openLabel={(row) => `Open ${row.model}`}
                onOpen={(row) => open({ kind: "requests", record: row })}
                openOnRowPress
              />
            </Show>
            <Show when={kind() === "egress"}>
              <DataTable
                label="Egress decisions"
                columns={auditColumns}
                rows={audit()}
                rowKey={(row) => `${row.ts} ${row.tenant} ${row.identity} ${row.host} ${row.port}`}
                openLabel={(row) => `Open ${row.host}`}
                onOpen={(row) => open({ kind: "egress", record: row })}
                openOnRowPress
              />
            </Show>
            <Show when={kind() === "events"}>
              <DataTable
                label="VM events"
                columns={eventColumns}
                rows={events()}
                rowKey={(row) => `${row.ts} ${row.tenant} ${row.kind} ${row.detail}`}
                openLabel={(row) => `Open ${row.kind}`}
                onOpen={(row) => open({ kind: "events", record: row })}
                openOnRowPress
              />
            </Show>
          </Show>
        </Show>
      </Show>

      <Drawer
        side="end"
        open={selected() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) close()
        }}
      >
        <DrawerBackdrop class="bg-scrim" />
        <DrawerContent class="flex h-full w-[min(92vw,32rem)] flex-col bg-raised shadow-pop">
          <Show when={selected()}>
            {(entry) => (
              <>
                <div class="flex items-start gap-3 border-b border-line px-5 py-4">
                  <div class="min-w-0 flex-1">
                    <DrawerTitle class="truncate text-base font-semibold text-ink">{entryTitle(entry())}</DrawerTitle>
                    <div class="truncate text-xs text-ink-subtle">
                      {dateTime(entry().record.ts)} · {tenantDescription(tenantOf(entry()))}
                    </div>
                  </div>
                  <DrawerClose
                    aria-label={`Close ${entryTitle(entry())}`}
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-lg"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
                  <pre class="overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap text-ink-muted">
                    {JSON.stringify(entry().record, null, 2)}
                  </pre>
                </div>
              </>
            )}
          </Show>
        </DrawerContent>
      </Drawer>
    </Page>
  )
}
