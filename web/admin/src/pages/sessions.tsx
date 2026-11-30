import { useInterval } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { StatusDot } from "@loftbox/shared/ui/badge"
import { ChoiceSelect } from "@loftbox/shared/ui/select"
import { createSignal, For, Show, untrack } from "solid-js"
import { dateTime, tenantLabel } from "../format.ts"
import type { AdminApi, AgentSession, AgentSessionsView, SessionBackup, SessionCoverage, TenantRow } from "../http.ts"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"

const coverageLabels: Record<SessionCoverage["state"], string> = {
  listed: "Listed",
  "not-checked": "Not checked",
  unsupported: "Listing unavailable",
  locked: "Sign-in locked",
  "sign-in": "Sign-in required",
  unavailable: "Could not list",
}

const historyLabels: Record<AgentSession["history"], string> = {
  captured: "Captured",
  pending: "Not captured yet",
  unreadable: "Unreadable log",
}

const archiveSize = (bytes: number): string =>
  bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MiB` : `${Math.max(1, Math.ceil(bytes / 1024))} KiB`

function beginDownload(raw: string) {
  const link = new URL(raw)
  if ((link.protocol !== "https:" && link.protocol !== "http:") || link.pathname !== "/_loftbox/session-backup" || link.username || link.password) {
    throw new Error("Invalid backup download")
  }
  const anchor = document.createElement("a")
  anchor.href = link.href
  anchor.referrerPolicy = "no-referrer"
  anchor.download = ""
  anchor.click()
}

export function SessionsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [tenants, setTenants] = createSignal<readonly TenantRow[] | null>(null)
  const [tenantError, setTenantError] = createSignal(false)
  const [selected, setSelected] = createSignal("")
  const [view, setView] = createSignal<AgentSessionsView | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal(false)
  const [action, setAction] = createSignal<string | null>(null)
  const [confirming, setConfirming] = createSignal<string | null>(null)
  const [message, setMessage] = createSignal("")
  const [actionError, setActionError] = createSignal("")
  let generation = 0

  const loadView = async (id: string, clear = false) => {
    const current = ++generation
    if (clear) setView(null)
    setLoading(true)
    setLoadError(false)
    try {
      const result = await api.agentSessions(id)
      if (current === generation) setView(result)
    } catch {
      if (current === generation) setLoadError(true)
    } finally {
      if (current === generation) setLoading(false)
    }
  }

  const chooseTenant = (id: string) => {
    setSelected(id)
    setConfirming(null)
    setActionError("")
    setMessage("")
    void loadView(id, true)
  }

  const loadTenants = async (initial = false) => {
    if (!initial) setTenantError(false)
    try {
      const rows = await api.tenants()
      setTenants(rows)
      const first = rows[0]
      if (first) chooseTenant(first.id)
    } catch {
      setTenantError(true)
    }
  }
  void loadTenants(true)

  const refresh = () => {
    const id = selected()
    if (id && !loading() && action() === null && confirming() === null) void loadView(id)
  }
  useInterval(refresh, 15_000)

  const perform = async (key: string, work: (id: string) => Promise<string>, reload: boolean) => {
    const id = selected()
    if (action() !== null || !id) return
    setAction(key)
    setActionError("")
    setMessage("")
    try {
      const result = await work(id)
      if (selected() === id) {
        setMessage(result)
        if (reload) await loadView(id)
      }
    } catch (err) {
      if (selected() === id) setActionError(err instanceof Error ? err.message : "Action could not be completed.")
    } finally {
      setAction(null)
    }
  }

  const backup = () => void perform("backup", async (id) => {
    await api.backupSessions(id)
    return "Backup saved. Review capture coverage below."
  }, true)

  const stop = (id: string) => {
    setConfirming(null)
    void perform(id, async (tenant) => {
      await api.cancelSession(tenant, id)
      return "Stop requested. Status updates when the agent responds."
    }, true)
  }

  const download = (item: SessionBackup) => void perform(item.id, async (id) => {
    const link = await api.sessionBackupLink(id, item.id)
    beginDownload(link.url)
    return "Backup download requested."
  }, false)

  const latest = () => view()?.backups.find((item) => item.manifest !== undefined)?.manifest
  const live = () => view()?.inventory !== undefined && view()?.vm.state === "running" && !loadError()
  const sessions = () => view()?.inventory?.sessions ?? latest()?.sessions ?? []
  const coverage = () => view()?.inventory?.agents ?? latest()?.agents ?? []
  const sessionColumns: readonly Column<AgentSession>[] = [
    { key: "id", header: "Task ID", cell: (row) => <span class="break-all font-mono text-xs text-ink-muted">{row.id}</span> },
    { key: "agent", header: "Agent", cell: (row) => row.agent || "Unknown" },
    { key: "updated", header: "Last activity", cell: (row) => <span class="whitespace-nowrap text-ink-muted">{dateTime(row.updated)}</span> },
    {
      key: "status", header: "Status", cell: (row) => (
        <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
          <StatusDot tone={live() ? row.awaitingApproval ? "warning" : row.busy ? "accent" : "neutral" : "neutral"} />
          {row.awaitingApproval ? live() ? "Needs approval" : "Was waiting" : row.busy ? live() ? "Working" : "Was working" : "Idle"}
        </span>
      ),
    },
    { key: "history", header: "History", cell: (row) => historyLabels[row.history] },
    {
      key: "action", header: "", align: "end", cell: (row) => (
        <Show when={live() && row.busy}>
          <Show when={confirming() === row.id} fallback={
            <Button size="sm" variant="secondary" aria-label={`Stop task ${row.id}`} disabled={action() !== null} onClick={() => setConfirming(row.id)}>Stop task</Button>
          }>
            <div class="flex flex-col items-end gap-2">
              <span class="text-xs text-ink-muted">Stop this turn?</span>
              <div class="flex gap-1">
                <Button size="xs" variant="ghost" onClick={() => setConfirming(null)}>Keep running</Button>
                <span data-agent-confirm="Cancels the tenant's active task">
                  <Button size="xs" variant="danger" onClick={() => stop(row.id)}>Confirm stop</Button>
                </span>
              </div>
            </div>
          </Show>
        </Show>
      ),
    },
  ]
  const backupColumns: readonly Column<SessionBackup>[] = [
    { key: "date", header: "Saved", cell: (row) => dateTime(row.storedAt) },
    { key: "sessions", header: "Session histories", cell: (row) => {
      const records = row.manifest?.sessions
      if (!records) return "Unreadable backup"
      const count = records.filter((record) => record.history === "captured").length
      return `${count} of ${records.length} captured`
    } },
    { key: "size", header: "Size", align: "end", cell: (row) => archiveSize(row.bytes) },
    {
      key: "download", header: "", align: "end", cell: (row) => (
        <span data-agent-confirm="Downloads the tenant's session histories">
          <Button size="sm" variant="secondary" icon="download" aria-label={`Download backup ${row.id.slice(0, 12)}`} disabled={action() !== null || !row.manifest} onClick={() => download(row)}>Download</Button>
        </span>
      ),
    },
  ]

  return (
    <Page title="Sessions" action={<Button variant="ghost" icon="refresh" disabled={!selected() || loading() || action() !== null || confirming() !== null} onClick={refresh}>Refresh</Button>}>
      <Show when={!tenantError()} fallback={<LoadFailure message="Couldn't load tenants." onRetry={() => void loadTenants()} />}>
        <Show when={tenants()} fallback={<TableSkeleton label="Loading session inventory…" columns={5} />}>
          {(rows) => (
            <Show when={rows().length > 0} fallback={<Empty icon="listChecks" message="No tenants have signed in yet." />}>
              <div class="mb-4 flex flex-wrap items-center gap-3">
                <span class="text-xs font-medium text-ink-subtle">Tenant</span>
                <ChoiceSelect label="Tenant" items={rows().map((row) => ({ value: row.id, label: tenantLabel(row), description: row.email }))} value={selected()} disabled={action() !== null} onValueChange={chooseTenant} />
                <div class="flex-1" />
                <span data-agent-confirm="Captures the tenant's available session histories for compliance review">
                  <Button icon="download" disabled={view()?.vm.state !== "running" || action() !== null || loadError()} onClick={backup}>{action() === "backup" ? "Backing up…" : "Create backup"}</Button>
                </span>
              </div>
              <Show when={actionError()}>{(error) => <RowError message={error()} />}</Show>
              <Show when={message()}>{(status) => <output class="mb-3 block text-sm text-ink-muted">{status()}</output>}</Show>
              <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load session inventory." onRetry={() => void loadView(selected())} />}>
                <Show when={view()} fallback={<TableSkeleton label="Loading sessions…" columns={5} />}>
                  {(current) => (
                    <div class="flex flex-col gap-6">
                      <section aria-label="Task inventory" class="flex flex-col gap-3">
                        <h2 class="text-sm font-semibold text-ink">{live() ? "Live tasks" : "Last saved tasks"}</h2>
                        <Show when={!live()}>
                          <p class="text-sm text-ink-muted">{current().vm.state === "running" ? "Live session inventory is unavailable. Showing the last backup, if one exists." : "This workspace is not running. Showing the last backup, if one exists."}</p>
                        </Show>
                        <Show when={sessions().length > 0} fallback={<Empty icon="listChecks" message={live() ? "No sessions have been found yet." : "No saved session inventory."} />}>
                          <DataTable label="Agent sessions" rows={sessions()} columns={sessionColumns} rowKey={(row) => row.id} />
                        </Show>
                        <Show when={coverage().length > 0}>
                          <div class="flex flex-wrap gap-x-4 gap-y-2 text-xs text-ink-muted">
                            <For each={coverage()}>{(item) => <span><span class="font-medium text-ink">{item.agent}</span> · {coverageLabels[item.state]}</span>}</For>
                          </div>
                        </Show>
                      </section>
                      <section aria-label="Session backups" class="flex flex-col gap-3">
                        <h2 class="text-sm font-semibold text-ink">Backups</h2>
                        <p class="text-sm text-ink-muted">Backups contain the available session history, including prompts, responses and tool records. They don't include agent sign-in files. Unsupported or locked agents may have additional history that isn't captured.</p>
                        <Show when={current().backups.length > 0} fallback={<Empty icon="download" message="No saved backups yet." />}>
                          <DataTable label="Session backups" rows={current().backups} columns={backupColumns} rowKey={(row) => row.id} />
                        </Show>
                      </section>
                    </div>
                  )}
                </Show>
              </Show>
            </Show>
          )}
        </Show>
      </Show>
    </Page>
  )
}
