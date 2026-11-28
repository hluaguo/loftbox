import { dateTime, relativeTime, spend } from "../format.ts"
import type { AdminApi, EgressAuditLine, GatewayRequest, VmEvent } from "../http.ts"
import { Empty, LoadFailure, Page } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Segmented, type Segment } from "@loftbox/shared/ui/segmented"
import { Icon } from "@loftbox/shared/ui/icon"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import { createSignal, Show, untrack } from "solid-js"

type Kind = "requests" | "egress" | "events"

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
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal(false)
  const [kind, setKind] = createSignal<Kind>("requests")
  const [range, setRange] = createSignal("24h")
  const [selected, setSelected] = createSignal<Entry | null>(null)

  const sinceFor = (value: string): number | undefined => {
    const span = rangeMs[value]
    return span === undefined ? undefined : Math.floor((Date.now() - span) / 1000)
  }

  let generation = 0

  const load = async (value: string) => {
    const current = ++generation
    const since = sinceFor(value)
    try {
      const [requestList, auditList, eventList] = await Promise.all([
        api.requests(since),
        api.egressAudit(since),
        api.events(since),
      ])
      if (current !== generation) return
      setRequests(requestList)
      setAudit(auditList)
      setEvents(eventList)
      setLoaded(true)
      setLoadError(false)
    } catch {
      if (current !== generation) return
      setLoadError(true)
    }
  }
  void load(range())

  const chooseRange = (value: string) => {
    setRange(value)
    void load(value)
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
      <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load activity." onRetry={() => void load(range())} />}>
        <Show when={loaded()} fallback={<TableSkeleton label="Loading activity…" columns={5} />}>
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
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-full"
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
