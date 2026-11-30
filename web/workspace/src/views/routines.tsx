import { useNow } from "@loftbox/shared/effects"
import type { Cadence, Routine, RoutineInput, RoutinesApi } from "@loftbox/shared/api"
import { Badge } from "@loftbox/shared/ui/badge"
import { Disclosure } from "@loftbox/shared/ui/disclosure"
import { Icon } from "@loftbox/shared/ui/icon"
import { ActionMenu } from "@loftbox/shared/ui/menu"
import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect } from "@loftbox/shared/ui/select"
import { Field, FieldLabel } from "@ui-sdk/solid/field"
import { Input } from "@ui-sdk/solid/input"
import { Textarea } from "@ui-sdk/solid/textarea"
import { createSignal, For, onSettled, Show } from "solid-js"

const choices = [{ value: "once", label: "Once" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }]
const field = "w-full rounded-lg border border-edge bg-raised px-3 py-2 text-[13px] text-ink"
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
function localDate(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function formatDate(value: string, zone: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(value))
}

export function Routines(props: { api?: RoutinesApi; onPrepare: (instruction: string) => void }) {
  const now = useNow()
  const [rows, setRows] = createSignal<Routine[]>([])
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [editing, setEditing] = createSignal<Routine | "new" | null>(null)
  const [name, setName] = createSignal("")
  const [instruction, setInstruction] = createSignal("")
  const [cadence, setCadence] = createSignal<Cadence>("weekly")
  const [start, setStart] = createSignal("")
  const [deleting, setDeleting] = createSignal<string | null>(null)
  let heading: HTMLHeadingElement | undefined
  let newButton: HTMLButtonElement | undefined
  let editOpener: HTMLButtonElement | undefined
  let nameInput: HTMLInputElement | undefined
  const load = async () => {
    if (!props.api) { setError("Routines are unavailable in this workspace."); setLoading(false); return }
    setLoading(true)
    try { setRows(await props.api.list()); setError("") }
    catch { setError("Couldn't load routines. Try refreshing.") }
    finally { setLoading(false) }
  }
  onSettled(() => { heading?.focus(); void load() })
  const edit = (row: Routine | "new", opener?: HTMLButtonElement) => {
    editOpener = opener
    setEditing(row)
    setDeleting(null)
    setName(row === "new" ? "" : row.name)
    setInstruction(row === "new" ? "" : row.instruction)
    setCadence(row === "new" ? "weekly" : row.cadence)
    setStart(localDate(row === "new" ? new Date(Date.now() + 3600000) : new Date(row.start)))
    queueMicrotask(() => { nameInput?.focus(); nameInput?.scrollIntoView({ block: "nearest" }) })
  }
  const closeEditor = () => {
    setEditing(null)
    queueMicrotask(() => (editOpener?.isConnected ? editOpener : newButton)?.focus())
  }
  const mutate = async (operation: (api: RoutinesApi) => Promise<Routine[]>, after?: () => void) => {
    if (!props.api || busy()) return
    setBusy(true); setError("")
    try { setRows(await operation(props.api)); after?.() }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't save routine.") }
    finally { setBusy(false) }
  }
  const save = () => {
    const current = editing()
    if (!current || !name().trim() || !instruction().trim() || !start()) return
    const parsed = new Date(start())
    if (!Number.isFinite(parsed.getTime())) { setError("Choose a valid date and time."); return }
    const input: RoutineInput = { name: name().trim(), instruction: instruction().trim(), cadence: cadence(), zone: current !== "new" && localDate(new Date(current.start)) === start() ? current.zone : deviceZone(), start: current !== "new" && localDate(new Date(current.start)) === start() ? current.start : parsed.toISOString(), paused: current !== "new" && current.paused }
    void mutate((api) => api.save(input, current === "new" ? undefined : current.id), closeEditor)
  }
  const due = (row: Routine) => !row.paused && !!row.next && Date.parse(row.next) <= now()
  const scheduleLabel = (row: Routine) => row.paused ? "Paused" : due(row) ? "Due now" : row.next ? `Next: ${formatDate(row.next, row.zone)}` : "No more reminders"
  const act = (id: string, action: "pause" | "resume" | "handled") => void mutate((api) => api.action(id, action))
  const remove = (id: string) => void mutate((api) => api.remove(id), () => setDeleting(null))
  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-3xl px-6 pt-4 pb-12">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h1 ref={(el) => { heading = el }} tabindex="-1" class="text-xl font-semibold tracking-tight text-ink">Routines</h1>
          <Button variant="primary" icon="plus" disabled={busy() || !props.api} ref={(element) => { newButton = element }} onClick={() => edit("new", newButton)}>New routine</Button>
        </div>
        <p class="mt-2 text-[13px] text-ink-muted">Plan repeat work. Due reminders stay here until you handle them; nothing starts automatically.</p>
        <Show when={error()}><p role="alert" class="mt-4 text-[13px] text-ink">{error()}</p><Button onClick={() => void load()}>Refresh</Button></Show>
        <Show when={editing()}>
          <section aria-label="Edit routine" class="mt-6 flex flex-col gap-4 rounded-xl border border-line bg-raised p-4">
            <h2 class="text-sm font-semibold text-ink">{editing() === "new" ? "New routine" : "Edit routine"}</h2>
            <Field name="routine-name" class="flex flex-col gap-1"><FieldLabel class="text-xs text-ink-muted">Routine name</FieldLabel><Input ref={(element) => { nameInput = element }} class={field} value={name()} onValueChange={setName} /></Field>
            <Field name="routine-instruction" class="flex flex-col gap-1"><FieldLabel class="text-xs text-ink-muted">Instructions</FieldLabel><Textarea class={field} rows={4} value={instruction()} onValueChange={setInstruction} /></Field>
            <div class="flex flex-col items-start gap-1"><span class="text-xs text-ink-muted">Repeat</span><ChoiceSelect label="Repeat" items={choices} value={cadence()} onValueChange={(value) => setCadence(value as Cadence)} /></div>
            <label class="flex flex-col gap-1 text-xs text-ink-muted">Start date and time<input type="datetime-local" class={field} value={start()} onInput={(event) => setStart(event.currentTarget.value)} /></label>
            <p class="text-xs text-ink-muted">Time zone: {deviceZone()}</p>
            <div class="flex justify-end gap-2"><Button variant="ghost" onClick={closeEditor}>Cancel</Button><Button variant="primary" disabled={busy() || !name().trim() || !instruction().trim() || !start()} onClick={save}>Save routine</Button></div>
          </section>
        </Show>
        <Show when={!loading()} fallback={<p class="mt-8 text-sm text-ink-muted">Loading routines…</p>}>
          <Show when={rows().length > 0} fallback={<div class="mt-10 rounded-xl border border-line p-6"><h2 class="text-sm font-medium text-ink">No routines yet</h2><p class="mt-1 text-xs text-ink-muted">Save an instruction and choose when to revisit it.</p></div>}>
            <div class="mt-6 divide-y divide-line rounded-xl border border-line">
              <For each={rows()} keyed={(row) => row.id}>{(row) => {
                let manage: HTMLButtonElement | undefined
                return (
                  <section class="flex flex-col gap-3 p-4">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div class="min-w-0 flex-1">
                        <h2 class="text-sm font-medium text-ink">{row().name}</h2>
                        <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          <Show when={due(row())} fallback={<span>{scheduleLabel(row())}</span>}><Badge tone="warning">Due now</Badge></Show>
                          <span>{row().cadence}</span>
                        </div>
                      </div>
                      <Button onClick={() => props.onPrepare(row().instruction)}>Prepare task</Button>
                      <ActionMenu
                        label={`Manage ${row().name}`}
                        disabled={busy()}
                        triggerRef={(element) => { manage = element }}
                        trigger={<Icon name="more" />}
                        triggerClass="ui-button-frame ui-btn-ghost size-8 shrink-0 justify-center rounded-lg"
                        items={[{ value: "edit", label: "Edit" }, { value: row().paused ? "resume" : "pause", label: row().paused ? "Resume" : "Pause" }, { value: "delete", label: "Delete" }]}
                        onAction={(value) => {
                          if (busy()) return
                          if (value === "edit") edit(row(), manage)
                          else if (value === "pause" || value === "resume") act(row().id, value)
                          else if (value === "delete") setDeleting(row().id)
                        }}
                      />
                    </div>
                    <p class="whitespace-pre-wrap break-words text-[13px] text-ink-muted">{row().instruction}</p>
                    <Show when={row().lastHandled}>{(last) => <p class="text-xs text-ink-muted">Last handled: {formatDate(last(), row().zone)}</p>}</Show>
                    <Show when={(row().history?.length ?? 0) > 0}>
                      <Disclosure summary="Reminder history">
                        <ul class="flex flex-col gap-1 text-xs text-ink-muted">
                          <For each={row().history ?? []} keyed={(item) => item.handledAt}>{(item) => <li>Due {formatDate(item().dueAt, row().zone)} · Handled {formatDate(item().handledAt, row().zone)}</li>}</For>
                        </ul>
                      </Disclosure>
                    </Show>
                    <Show when={due(row())}><div><Button disabled={busy()} onClick={() => act(row().id, "handled")}>Mark handled</Button></div></Show>
                    <Show when={deleting() === row().id}>
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="min-w-0 flex-1 text-xs text-ink-muted">Delete this routine?</span>
                        <Button variant="danger" disabled={busy()} onClick={() => remove(row().id)}>Delete routine</Button>
                        <Button ref={(element) => queueMicrotask(() => element.focus())} onClick={() => { setDeleting(null); queueMicrotask(() => manage?.focus()) }}>Keep</Button>
                      </div>
                    </Show>
                  </section>
                )
              }}</For>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}
