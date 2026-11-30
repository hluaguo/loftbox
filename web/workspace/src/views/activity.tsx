import type { ToolCallContent, ToolKind } from "@agentclientprotocol/sdk"
import { useNow } from "@loftbox/shared/effects"
import { cls } from "@loftbox/shared/ui/cls"
import { Icon, type IconName, Spinner } from "@loftbox/shared/ui/icon"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import type { JSX } from "@solidjs/web"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { changedInReply, type TimelineItem, type ToolCallState } from "../state/workspace.ts"
import { formatDuration, toolCommand } from "./format.ts"

export type WorkItem = Extract<TimelineItem, { kind: "tool" | "thought" }>
type ToolItem = Extract<WorkItem, { kind: "tool" }>

export const LIVE_PREVIEW = 5

const kindIcon: Record<ToolKind, IconName> = {
  read: "file",
  edit: "pencil",
  delete: "close",
  move: "folder",
  search: "search",
  execute: "terminal",
  think: "spark",
  fetch: "globe",
  switch_mode: "spark",
  other: "spark",
}

export function iconFor(call: ToolCallState): IconName {
  return kindIcon[call.kind ?? "other"]
}

const fsActions: Record<string, readonly [string, string]> = {
  read: ["read a file", "Read a file"],
  list: ["list files", "Listed files"],
  search: ["search your files", "Searched your files"],
  write: ["save a file", "Saved a file"],
  edit: ["update a file", "Updated a file"],
  delete: ["delete a file", "Deleted a file"],
}

const actionByKind: Partial<Record<ToolKind, readonly [string, string]>> = {
  read: ["read a file", "Read a file"],
  edit: ["save a file", "Saved a file"],
  move: ["move a file", "Moved a file"],
  delete: ["delete a file", "Deleted a file"],
  search: ["search your files", "Searched your files"],
  execute: ["run a command", "Ran a command"],
  fetch: ["visit a page", "Visited a page"],
}

const rawToolNames = new Set(["shell", "bash", "execute", "fs", "files", "read", "edit", "write", "delete", "list", "search", "move", "fetch", "think"])

export type StepCall = {
  readonly title?: string | null
  readonly kind?: ToolKind | null
  readonly rawInput?: unknown
}

function fsAction(call: StepCall): readonly [string, string] | undefined {
  const title = (call.title ?? "").trim().toLowerCase()
  if (title !== "fs" && title !== "files") return undefined
  const input = call.rawInput
  if (typeof input !== "object" || input === null) return undefined
  const action = Reflect.get(input, "action")
  return typeof action === "string" ? fsActions[action] : undefined
}

export function stepAction(call: StepCall): readonly [string, string] | undefined {
  const named = fsAction(call)
  if (named) return named
  const title = (call.title ?? "").trim().toLowerCase()
  if (!rawToolNames.has(title) || !call.kind) return undefined
  return actionByKind[call.kind]
}

const rowClass = "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-start text-[13px]/5"
const chevronSlot =
  "ms-auto grid size-[18px] shrink-0 place-items-center rounded-lg text-ink-subtle transition-colors group-hover/row:bg-pressed motion-reduce:transition-none"

export function DiffPreview(props: { path: string; newText: string; oldText?: string | null }) {
  const oldLines = () => (props.oldText ? props.oldText.replace(/\n$/, "").split("\n") : [])
  const lines = () => props.newText.replace(/\n$/, "").split("\n")
  return (
    <div class="overflow-hidden rounded-xl border border-line bg-sunken">
      <div class="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs text-ink-muted">
        <Icon name="file" class="size-3.5" />
        <span class="min-w-0 truncate font-medium text-ink">{props.path}</span>
        <span class="shrink-0">{props.oldText ? "changed" : "new file"}</span>
      </div>
      <pre class="max-h-56 overflow-auto px-3 py-2 font-mono text-xs/5 text-ink">
        <For each={oldLines()}>
          {(line) => (
            <div class="flex gap-2">
              <span aria-hidden="true" class="select-none text-danger">-</span>
              <span class="whitespace-pre-wrap text-ink-muted">{line}</span>
            </div>
          )}
        </For>
        <For each={lines()}>
          {(line) => (
            <div class="flex gap-2">
              <span aria-hidden="true" class="select-none text-success">+</span>
              <span class="whitespace-pre-wrap">{line}</span>
            </div>
          )}
        </For>
      </pre>
    </div>
  )
}

function contentText(content: ToolCallContent): string | null {
  return content.type === "content" && content.content.type === "text" ? content.content.text : null
}

function contentImage(content: ToolCallContent): string | null {
  if (content.type !== "content" || content.content.type !== "image") return null
  return `data:${content.content.mimeType};base64,${content.content.data}`
}

function StepContent(props: { content: readonly ToolCallContent[]; command: string | null }) {
  return (
    <div class="flex flex-col gap-2 ps-8 pe-2 pt-1 pb-2">
      <Show when={props.command}>
        {(line) => (
          <pre class="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap break-words text-ink">
            {line()}
          </pre>
        )}
      </Show>
      <For each={props.content}>
        {(content) => (
          <Switch>
            <Match when={content.type === "diff" && content}>
              {(diff) => <DiffPreview path={diff().path} newText={diff().newText} oldText={diff().oldText} />}
            </Match>
            <Match when={contentText(content)}>
              {(value) => (
                <pre class="max-h-40 overflow-auto rounded-lg bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap text-ink-muted">
                  {value()}
                </pre>
              )}
            </Match>
            <Match when={contentImage(content)}>
              {(src) => <img src={src()} alt="Workspace screenshot" class="max-h-64 rounded-lg border border-line" />}
            </Match>
            <Match when={content.type === "terminal"}>
              <div class="inline-flex w-fit items-center gap-1.5 rounded-lg border border-line bg-sunken px-2.5 py-1 text-xs text-ink-muted">
                <Icon name="terminal" class="size-3.5" />
                Ran in the terminal
              </div>
            </Match>
          </Switch>
        )}
      </For>
    </div>
  )
}

function ExpandableRow(props: { label: string; head: JSX.Element; children: JSX.Element }) {
  return (
    <Collapsible class="group/item">
      <CollapsibleTrigger
        aria-label={props.label}
        class={cls(rowClass, "group/row transition-colors hover:bg-hover motion-reduce:transition-none")}
      >
        {props.head}
        <span aria-hidden="true" class={chevronSlot}>
          <Icon name="chevronRight" class="size-3 transition-transform duration-150 group-data-open/item:rotate-90 motion-reduce:transition-none" />
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel class="ui-collapsible-panel">{props.children}</CollapsiblePanel>
    </Collapsible>
  )
}

const watchTitles = ["desktop", "browser", "computer"]

function ToolRow(props: { item: ToolItem; live: boolean; agent: string; onWatch?: () => void }) {
  const call = () => props.item.call
  const command = () => toolCommand(call())
  const detailed = () => Boolean(call().content?.length) || command() !== null
  const running = () => props.live && (call().status === "in_progress" || call().status === "pending")
  const failed = () => call().status === "failed"
  const watchable = () => {
    if (!running() || !props.onWatch) return undefined
    const title = call().title.toLowerCase()
    return call().kind === "fetch" || watchTitles.some((word) => title.includes(word)) ? props.onWatch : undefined
  }
  const label = () => stepAction(call())?.[1] ?? call().title
  const head = () => (
    <>
      <span aria-hidden="true" class="grid size-4 shrink-0 place-items-center text-ink-subtle">
        <Show when={running()} fallback={<Icon name={failed() ? "alert" : iconFor(call())} class={cls("size-3.5", failed() && "text-danger")} />}>
          <Spinner class="size-3.5 text-ink-muted" />
        </Show>
      </span>
      <span class={cls("min-w-0 truncate", running() ? "text-ink" : "text-ink-muted")}>{label()}</span>
      <Show when={failed()}>
        <span class="shrink-0 text-xs text-danger">Failed</span>
      </Show>
    </>
  )
  return (
    <li class="ui-enter flex min-w-0 items-start gap-1">
      <div class="min-w-0 flex-1">
        <Show when={detailed()} fallback={<div class={rowClass}>{head()}</div>}>
          <ExpandableRow label={`${label()}, show details`} head={head()}>
            <StepContent content={call().content ?? []} command={command()} />
          </ExpandableRow>
        </Show>
      </div>
      <Show when={watchable()}>
        <BaseButton
          onClick={() => props.onWatch?.()}
          class="ui-button-frame ui-btn-secondary inline-flex h-6 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-medium select-none"
        >
          <Icon name="eye" class="size-3.5" />
          Watch
        </BaseButton>
      </Show>
    </li>
  )
}

function ThoughtRow(props: { item: Extract<WorkItem, { kind: "thought" }> }) {
  const text = () => props.item.text.trim()
  const head = (full: boolean) => (
    <>
      <span aria-hidden="true" class="grid size-4 shrink-0 place-items-center text-ink-subtle">
        <Icon name="spark" class="size-3.5" />
      </span>
      <span class={cls("min-w-0 text-ink-muted", full ? "whitespace-pre-wrap" : "truncate")}>{text()}</span>
    </>
  )
  return (
    <li class="ui-enter min-w-0">
      <Show when={text().length > 90 || text().includes("\n")} fallback={<div class={rowClass}>{head(false)}</div>}>
        <ExpandableRow label="Show full thought" head={head(false)}>
          <p class="ps-8 pe-2 pb-2 text-[13px]/5 whitespace-pre-wrap text-ink-muted">{text()}</p>
        </ExpandableRow>
      </Show>
    </li>
  )
}

const verbs: Partial<Record<ToolKind, readonly [string, string]>> = {
  read: ["Read 1 file", "Read {n} files"],
  search: ["Searched once", "Searched {n} times"],
  fetch: ["Visited 1 page", "Visited {n} pages"],
  edit: ["Updated 1 file", "Updated {n} files"],
  execute: ["Ran 1 step", "Ran {n} steps"],
}

export function summarizeWork(items: readonly WorkItem[]): string {
  const counts = new Map<string, number>()
  let other = 0
  for (const item of items) {
    if (item.kind !== "tool") continue
    const kind = item.call.kind ?? "other"
    if (verbs[kind]) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    else other += 1
  }
  const parts = [...counts].map(([kind, n]) => {
    const [one, many] = verbs[kind as ToolKind] ?? ["", ""]
    return n === 1 ? one : many.replace("{n}", String(n))
  })
  if (other > 0) parts.push(other === 1 ? "1 other step" : `${other} other steps`)
  if (parts.length === 0) return "Thought it through"
  return parts.map((part, i) => (i === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1))).join(", ")
}

export function workSpan(items: readonly WorkItem[], startedAt: number): number {
  let end = startedAt
  for (const item of items) end = Math.max(end, item.kind === "tool" ? (item.doneAt ?? item.at) : item.at)
  return end - startedAt
}

function LiveElapsed(props: { startedAt: number; waiting?: boolean }) {
  const now = useNow(1000)
  return (
    <span>
      {props.waiting ? "Waiting for you…" : "Working…"} {formatDuration(Math.max(0, now() - props.startedAt))}
    </span>
  )
}

function failedStep(item: WorkItem): boolean {
  return item.kind === "tool" && item.call.status === "failed"
}

export function WorkBlock(props: {
  items: readonly WorkItem[]
  live: boolean
  agent: string
  startedAt: number
  waiting?: boolean
  onWatch?: () => void
}) {
  const [expanded, setExpanded] = createSignal(false)
  const showAll = () => expanded()
  const previewing = () => props.live && !showAll() && props.items.length > LIVE_PREVIEW
  const hidden = () => props.items.slice(0, props.items.length - LIVE_PREVIEW)
  const latest = () => props.items.slice(-LIVE_PREVIEW)
  const rows = () => (previewing() ? [...hidden().filter(failedStep), ...latest()] : props.items)
  const earlierSteps = () => hidden().filter((item) => !failedStep(item)).length
  const visible = () => props.live || showAll()
  const expandable = () => !props.live || props.items.length > LIVE_PREVIEW
  const doneLabel = () => {
    const span = workSpan(props.items, props.startedAt)
    return span >= 1000 ? `Worked for ${formatDuration(span)}` : summarizeWork(props.items)
  }
  const header = () => (
    <>
      <Show when={props.live && !props.waiting}>
        <span aria-hidden="true" class="grid size-4 shrink-0 place-items-center">
          <Spinner class="size-3.5 text-ink-muted" />
        </span>
      </Show>
      <span class={cls("min-w-0 break-words", props.live && "text-ink")}>
        <Show when={props.live} fallback={doneLabel()}>
          <LiveElapsed startedAt={props.startedAt} waiting={props.waiting} />
        </Show>
      </span>
    </>
  )
  return (
    <Collapsible open={visible()} onOpenChange={(next) => setExpanded(next)} class="flex min-w-0 flex-col" data-work-group="">
      <Show when={props.live} fallback={
        <CollapsibleTrigger class="group/work flex min-h-7 w-fit max-w-full items-center gap-2 rounded-lg text-start text-[13px] text-ink-muted transition-colors hover:text-ink motion-reduce:transition-none">
          {header()}
          <Icon name="chevronRight" class="size-3.5 shrink-0 transition-transform duration-150 group-data-open/work:rotate-90 motion-reduce:transition-none" />
        </CollapsibleTrigger>
      }>
        <Show when={expandable()} fallback={<div class="flex min-h-7 w-fit items-center gap-2 text-[13px] text-ink-muted">{header()}</div>}>
          <BaseButton aria-expanded={showAll() ? "true" : "false"} onClick={() => setExpanded(!expanded())} class="flex min-h-7 w-fit max-w-full items-center gap-2 rounded-lg text-start text-[13px] text-ink-muted transition-colors hover:text-ink motion-reduce:transition-none">
            {header()}
            <Icon name="chevronRight" class={cls("size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none", showAll() && "rotate-90")} />
          </BaseButton>
        </Show>
      </Show>
      <CollapsiblePanel class={props.live ? undefined : "ui-collapsible-panel"}>
        <ul aria-label={props.live ? `What ${props.agent} is doing` : `What ${props.agent} did`} class="-mx-2 flex min-w-0 flex-col pt-1">
          <Show when={previewing() && earlierSteps() > 0}>
            <li class="px-2 py-0.5 text-xs text-ink-subtle">{earlierSteps()} earlier steps</li>
          </Show>
          <For each={rows()}>
            {(item) => (
              <Switch>
                <Match when={item.kind === "tool" && item}>
                  {(tool) => <ToolRow item={tool()} live={props.live} agent={props.agent} onWatch={props.onWatch} />}
                </Match>
                <Match when={item.kind === "thought" && item}>{(thought) => <ThoughtRow item={thought()} />}</Match>
              </Switch>
            )}
          </For>
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  )
}

export function savedFiles(items: readonly WorkItem[]): string[] {
  return [...changedInReply(items).files]
}
