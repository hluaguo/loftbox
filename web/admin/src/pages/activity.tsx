import { dateTime, relativeTime, spend } from "../format.ts"
import type { AdminApi, EgressAuditLine, GatewayRequest, VmEvent } from "../http.ts"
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

export function ActivityPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [requests, setRequests] = createSignal<readonly GatewayRequest[]>([])
  const [audit, setAudit] = createSignal<readonly EgressAuditLine[]>([])
  const [events, setEvents] = createSignal<readonly VmEvent[]>([])
  const [status, setStatus] = createSignal<Record<Kind, LoadStatus>>({ requests: "loading", egress: "loading", events: "loading" })
  const [limits, setLimits] = createSignal(initialLimits)
  const [kind, setKind] = createSignal<Kind>("requests")
  const [range, setRange] = createSignal("24h")
  const [selected, setSelected] = createSignal<Entry | null>(null)

  let generation = 0
  let since = sinceFor("24h")

  const loadKind = async (which: Kind, current: number, start: number | undefined, limit: number, markLoading = true) => {
    if (markLoading) setStatus((previous) => ({ ...previous, [which]: "loading" }))
    const requested = limit === initialLimits[which] ? undefined : limit
    try {
      if (which === "requests") {
        const list = await api.requests(start, requested)
        if (current === generation) setRequests(list)
      } else if (which === "egress") {
        const list = await api.egressAudit(start, requested)
        if (current === generation) setAudit(list)
      } else {
        const list = await api.events(start, requested)
        if (current === generation) setEvents(list)
      }
      if (current !== generation) return
      setStatus((previous) => ({ ...previous, [which]: "loaded" }))
    } catch {
      if (current !== generation) return
      setStatus((previous) => ({ ...previous, [which]: "error" }))
    }
  }

  const load = (value: string) => {
    const current = ++generation
    since = sinceFor(value)
    setLimits(initialLimits)
    setRequests([])
    setAudit([])
    setEvents([])
    void loadKind("requests", current, since, initialLimits.requests)
    void loadKind("egress", current, since, initialLimits.egress)
    void loadKind("events", current, since, initialLimits.events)
  }
  void loadKind("requests", generation, since, initialLimits.requests, false)
  void loadKind("egress", generation, since, initialLimits.egress, false)
  void loadKind("events", generation, since, initialLimits.events, false)

  const count = () => kind() === "requests" ? requests().length : kind() === "egress" ? audit().length : events().length
  const limit = () => limits()[kind()]
  const possiblyMore = () => count() >= limit() || kind() === "egress"
  const loadOlder = () => {
    const which = kind()
    if (status()[which] !== "loaded") return
    const next = Math.min(limit() * 2, maximumLimits[which])
    setLimits((previous) => ({ ...previous, [which]: next }))
    void loadKind(which, generation, since, next)
  }

  const chooseRange = (value: string) => {
    setRange(value)
    setSelected(null)
    load(value)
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
    { key: "tenant", header: "Tenant", cell: (row) => <span class="text-ink-muted">{row.tenant}</span> },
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
    { key: "tenant", header: "Tenant", cell: (row) => <span class="text-ink-muted">{row.tenant}</span> },
    { key: "action", header: "Action", align: "end", cell: (row) => <span class="text-ink-muted">{row.action}</span> },
  ]

  const eventColumns: readonly Column<VmEvent>[] = [
    { key: "kind", header: "Event", cell: (row) => row.kind },
    {
      key: "ts",
      header: "Time",
      cell: (row) => <span class="text-ink-muted">{relativeTime(row.ts)}</span>,
    },
    { key: "tenant", header: "Tenant", cell: (row) => <span class="text-ink-muted">{row.tenant}</span> },
    {
      key: "detail",
      header: "Detail",
      cell: (row) => <span class="inline-block max-w-[22rem] truncate align-bottom text-ink-muted">{row.detail || "–"}</span>,
    },
  ]

  return (
    <Page title="Activity">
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
          </div>
      <Show when={status()[kind()] !== "error"} fallback={<LoadFailure message="Couldn't load activity." onRetry={() => void loadKind(kind(), generation, since, limit())} />}>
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
                rowKey={(row) => `${row.ts} ${row.host} ${row.port}`}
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
                rowKey={(row) => `${row.ts} ${row.kind} ${row.detail}`}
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
                      {dateTime(entry().record.ts)} · {tenantOf(entry())}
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
