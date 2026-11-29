import type { AgentInfo, ConnectionPhase, Connector, SessionSummary, WorkspaceStatus } from "@loftbox/shared/api"
import { useDelayedValue, useExpiries, useNow, useSubscription } from "@loftbox/shared/effects"
import { StatusDot } from "@loftbox/shared/ui/badge"
import { cls } from "@loftbox/shared/ui/cls"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { ActionMenu, type MenuAction } from "@loftbox/shared/ui/menu"
import { Button } from "@loftbox/shared/ui/button"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import { Input } from "@ui-sdk/solid/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { foldNeedsYou, type TaskStatus } from "../state/attention.ts"
import { formatBytes, formatDuration, relativeTime } from "./format.ts"

export type WorkspaceDestination = "settings" | "connectors"

const SETTLE_UNDO_MS = 5000

function StatusSlot(props: { status: TaskStatus }) {
  return (
    <span class="grid size-4 shrink-0 place-items-center">
      <Switch>
        <Match when={props.status === "working"}>
          <Spinner class="size-3.5 text-accent" label="Working" />
        </Match>
        <Match when={props.status === "approval" || props.status === "waiting-user"}>
          <span aria-hidden="true" class="size-2 rounded-full bg-warning" />
          <span class="sr-only">Needs you</span>
        </Match>
        <Match when={props.status === "unknown"}>
          <Icon name="circle" class="size-3.5 text-ink-subtle" />
          <span class="sr-only">Outcome unknown</span>
        </Match>
        <Match when={props.status === "failed"}>
          <span aria-hidden="true" class="size-2 rounded-full bg-danger" />
          <span class="sr-only">Failed</span>
        </Match>
        <Match when={props.status === "unread"}>
          <span aria-hidden="true" class="size-2 rounded-full bg-success" />
          <span class="sr-only">New result</span>
        </Match>
      </Switch>
    </span>
  )
}

function TaskRow(props: { row: () => RowProps }) {
  const started = () => {
    const row = props.row()
    return Number.isNaN(Date.parse(row.session.updated)) ? row.now : Date.parse(row.session.updated)
  }
  const subtitle = () =>
    props.row().reason ?? (props.row().status === "working" ? `Working · ${formatDuration(Math.max(0, props.row().now - started()))}` : props.row().agentLabel)
  const menuItems = (): readonly MenuAction[] => {
    if (props.row().undoSettle) return []
    if (props.row().settled) return [{ value: "unsettle", label: "Move back to Recent", icon: "refresh" }]
    if (props.row().status === "working") return []
    return [{ value: "settle", label: "Settle task", icon: "check" }]
  }
  return (
    <li class="group/task relative">
      <BaseButton
        aria-current={props.row().active ? "page" : undefined}
        onClick={() => props.row().onOpen(props.row().session.id)}
        class={cls(
          "flex w-full items-center gap-2 rounded-lg py-1.5 ps-2 pe-4 text-start transition-colors motion-reduce:transition-none",
          props.row().active ? "bg-hover text-ink" : "text-ink-muted hover:bg-hover hover:text-ink",
        )}
      >
        <StatusSlot status={props.row().status} />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class={cls("truncate text-[13px]", (props.row().active || props.row().status === "unread") && "font-medium text-ink")}>
            {props.row().session.title}
          </span>
          <Show when={subtitle()}>
            {(line) => (
              <span class="truncate text-xs text-ink-muted" title={line()}>
                {line()}
              </span>
            )}
          </Show>
        </span>
        <span class="shrink-0 text-xs text-ink-subtle tabular-nums group-hover/task:opacity-0 group-focus-within/task:opacity-0">
          {relativeTime(props.row().session.updated, props.row().now)}
        </span>
      </BaseButton>
      <Show when={props.row().undoSettle}>
        <div class="flex items-center gap-1 ps-2 pb-1 text-xs text-ink-muted">
          <span class="truncate">Moved to Settled ·</span>
          <Button size="xs" variant="ghost" ref={(element) => queueMicrotask(() => element.focus())} onClick={() => props.row().onUndoSettle(props.row().session.id)}>
            Undo
          </Button>
        </div>
      </Show>
      <Show when={menuItems().length > 0}>
        <span class="pointer-events-none absolute end-1 top-1/2 -translate-y-1/2 opacity-0 transition-opacity motion-reduce:transition-none group-focus-within/task:opacity-100 group-hover/task:opacity-100 [@media(hover:none)]:opacity-100">
          <ActionMenu
            label={`Task actions for ${props.row().session.title}`}
            trigger={<Icon name="more" class="size-3.5" />}
            triggerClass="pointer-events-auto ui-button-frame ui-btn-ghost size-6 justify-center rounded-full"
            items={menuItems()}
            onAction={(value) => {
              if (value === "settle") props.row().onSettle(props.row().session.id)
              else props.row().onUnsettle(props.row().session.id)
            }}
          />
        </span>
      </Show>
    </li>
  )
}

type RowProps = {
  readonly session: SessionSummary
  readonly active: boolean
  readonly status: TaskStatus
  readonly reason: string | null
  readonly settled: boolean
  readonly undoSettle: boolean
  readonly agentLabel: string | null
  readonly now: number
  readonly onOpen: (id: string) => void
  readonly onSettle: (id: string) => void
  readonly onUnsettle: (id: string) => void
  readonly onUndoSettle: (id: string) => void
}

function TaskList(props: { sessions: readonly SessionSummary[]; row: (session: SessionSummary) => RowProps }) {
  return (
    <ul class="flex flex-col gap-px">
      <For each={props.sessions}>{(session) => <TaskRow row={() => props.row(session)} />}</For>
    </ul>
  )
}

function TaskSection(props: { title: string; sessions: readonly SessionSummary[]; row: (session: SessionSummary) => RowProps }) {
  return (
    <Show when={props.sessions.length > 0}>
      <section aria-label={props.title} class="flex flex-col">
        <h2 class="px-2.5 pt-3 pb-1 text-xs font-medium text-ink-subtle">{props.title}</h2>
        <TaskList sessions={props.sessions} row={props.row} />
      </section>
    </Show>
  )
}

function NeedsYouSection(props: { sessions: readonly SessionSummary[]; activeId: string | null; row: (session: SessionSummary) => RowProps }) {
  const [expanded, setExpanded] = createSignal(false)
  const isApproval = (session: SessionSummary) => props.row(session).status === "approval"
  const collapsed = createMemo(() => foldNeedsYou(props.sessions, isApproval, props.activeId, 5))
  const visible = () =>
    expanded() ? foldNeedsYou(props.sessions, isApproval, props.activeId, Math.max(props.sessions.length, 5)).visible : collapsed().visible
  return (
    <Show when={props.sessions.length > 0}>
      <section aria-label="Needs you" class="flex flex-col">
        <h2 class="px-2.5 pt-3 pb-1 text-xs font-medium text-ink-subtle">Needs you</h2>
        <TaskList sessions={visible()} row={props.row} />
        <Show when={collapsed().hiddenCount > 0}>
          <BaseButton
            onClick={() => setExpanded(!expanded())}
            class="mx-1 mt-0.5 w-fit rounded-full px-1.5 py-0.5 text-xs font-medium text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
          >
            {expanded() ? "Show fewer" : `Show ${collapsed().hiddenCount} more`}
          </BaseButton>
        </Show>
      </section>
    </Show>
  )
}

function SettledSection(props: { sessions: readonly SessionSummary[]; row: (session: SessionSummary) => RowProps }) {
  return (
    <Show when={props.sessions.length > 0}>
      <Collapsible class="group/settled flex flex-col">
        <CollapsibleTrigger class="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-start text-xs font-medium text-ink-subtle transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none">
          <Icon
            name="chevronRight"
            class="size-3 transition-transform group-data-open/settled:rotate-90 motion-reduce:transition-none"
          />
          Settled ({props.sessions.length})
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <TaskList sessions={props.sessions} row={props.row} />
        </CollapsiblePanel>
      </Collapsible>
    </Show>
  )
}

type FooterState = "ready" | "starting" | "reconnecting" | "offline"

function WorkspaceFooter(props: { status: WorkspaceStatus | null; phase: ConnectionPhase; onReconnect?: () => void; onOpenSettings: (opener: HTMLElement) => void }) {
  const source = (): FooterState =>
    props.phase === "offline" ? "offline" : props.phase === "reconnecting" ? "reconnecting" : props.status?.ready ? "ready" : "starting"
  const shown = useDelayedValue(source, (state) => state === "ready", 400, 400)
  const label = () =>
    shown() === "offline" ? "Offline" : shown() === "reconnecting" ? "Reconnecting…" : shown() === "starting" ? "Starting workspace…" : "Workspace"
  return (
    <div class="flex h-10 shrink-0 items-center gap-1 border-t border-line px-2">
      <Popover>
        <PopoverTrigger
          aria-label="Workspace details"
          class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start text-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
        >
        <Switch fallback={<Icon name="monitor" class="size-3.5" />}>
          <Match when={shown() === "starting"}>
            <StatusDot tone="warning" pulse />
          </Match>
          <Match when={shown() === "reconnecting"}>
            <StatusDot tone="warning" pulse />
          </Match>
          <Match when={shown() === "offline"}>
            <StatusDot tone="danger" />
          </Match>
        </Switch>
        <span class="truncate">{label()}</span>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={6} class="w-72 rounded-xl border border-line bg-raised p-4 text-ink shadow-pop">
          <PopoverTitle class="text-sm font-semibold">Your workspace</PopoverTitle>
          <Show
            when={props.status}
            fallback={<p class="mt-1 text-xs text-ink-muted">Starting up. You can start typing; your message sends once it's ready.</p>}
          >
            {(status) => (
              <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                <dt class="text-ink-subtle">Status</dt>
                <dd class="flex items-center gap-1.5 text-ink">
                  <StatusDot tone={props.phase === "offline" ? "danger" : status().ready ? "success" : "warning"} />
                  {props.phase === "offline" ? "Offline" : status().ready ? (status().busy ? "Working" : "Ready") : "Starting"}
                </dd>
                <dt class="text-ink-subtle">Desktop browser</dt>
                <dd class="text-ink">{status().desktop.ok ? "Available" : "Unavailable"}</dd>
                <dt class="text-ink-subtle">Storage</dt>
                <dd class="text-ink tabular-nums">
                  {formatBytes(status().disk.usedBytes)} of {formatBytes(status().disk.totalBytes)} used
                </dd>
              </dl>
            )}
          </Show>
          <p class="mt-3 text-xs text-ink-muted">Your work runs in your workspace — you can close this tab and it keeps going.</p>
          <p class="mt-1 text-xs text-ink-subtle">Files and the desktop stay here between visits.</p>
          <Show when={props.phase === "offline" && props.onReconnect}>
            <BaseButton
              onClick={() => props.onReconnect?.()}
              class="ui-button-frame ui-btn-secondary mt-3 inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium select-none"
            >
              Reconnect
            </BaseButton>
          </Show>
        </PopoverContent>
      </Popover>
      <BaseButton
        aria-label="Settings"
        class="ui-button-frame ui-btn-ghost inline-flex size-7 items-center justify-center rounded-full"
        onClick={(event) => props.onOpenSettings(event.currentTarget)}
      >
        <Icon name="settings" />
      </BaseButton>
    </div>
  )
}

export function Sidebar(props: {
  agents: readonly AgentInfo[]
  sessions: readonly SessionSummary[]
  activeId: string | null
  drafting: boolean
  view: WorkspaceDestination | null
  status: WorkspaceStatus | null
  phase: ConnectionPhase
  statusOf: (session: SessionSummary) => TaskStatus
  needsYouReason: (session: SessionSummary) => string | null
  settled: (session: SessionSummary) => boolean
  onOpen: (id: string) => void
  onNew: (agent: string | null) => void
  onSettle: (id: string) => void
  onUnsettle: (id: string) => void
  onOpenView: (destination: WorkspaceDestination, opener: HTMLElement) => void
  onReconnect?: () => void
}) {
  const { connectors } = useLoftd()
  const [catalog, setCatalog] = createSignal<readonly Connector[]>([])
  const refreshCatalog = () => {
    void connectors.list().then(setCatalog)
  }
  refreshCatalog()
  useSubscription(() => connectors.subscribe(refreshCatalog))
  const connectedCount = () => catalog().filter((connector) => connector.state === "connected").length
  const [query, setQuery] = createSignal("")
  const now = useNow(1000)
  const defaultAgent = () => props.agents.find((a) => a.default) ?? props.agents[0]
  const others = () => props.agents.filter((a) => a.name !== defaultAgent()?.name)
  const agentLabel = (name: string) => (name === defaultAgent()?.name ? null : (props.agents.find((a) => a.name === name)?.label ?? name))
  const matching = () => {
    const q = query().trim().toLowerCase()
    return q ? props.sessions.filter((s) => s.title.toLowerCase().includes(q)) : props.sessions
  }
  const undo = useExpiries(SETTLE_UNDO_MS)
  const undoSettle = (session: SessionSummary) => undo.active().includes(session.id) && props.statusOf(session) === "settled"
  const stagedStatus = (session: SessionSummary): TaskStatus => (undoSettle(session) ? "idle" : props.statusOf(session))
  const withStatus = (statuses: readonly TaskStatus[]) => matching().filter((s) => statuses.includes(stagedStatus(s)))
  const needsYou = () => withStatus(["approval", "waiting-user", "unknown", "failed"])
  const row = (session: SessionSummary): RowProps => ({
    session,
    active: session.id === props.activeId,
    status: stagedStatus(session),
    reason: props.needsYouReason(session),
    settled: props.settled(session) && !undoSettle(session),
    undoSettle: undoSettle(session),
    agentLabel: agentLabel(session.agent),
    now: now(),
    onOpen: props.onOpen,
    onSettle: (id) => {
      props.onSettle(id)
      undo.start(id)
    },
    onUnsettle: props.onUnsettle,
    onUndoSettle: (id) => {
      props.onUnsettle(id)
      undo.clear(id)
    },
  })
  return (
    <nav aria-label="Tasks" class="flex h-full w-64 shrink-0 flex-col border-e border-line bg-sunken">
      <div class="flex h-12 items-center gap-2 px-4">
        <span class="grid size-6 place-items-center rounded-lg bg-accent text-on-accent">
          <Icon name="spark" class="size-3.5" />
        </span>
        <span class="text-sm font-semibold tracking-tight text-ink">Loftbox</span>
      </div>
      <div class="flex flex-col gap-px px-2 pb-1">
        <div class="flex items-center gap-0.5">
          <BaseButton
            onClick={() => props.onNew(null)}
            aria-current={props.drafting ? "page" : undefined}
            class={cls(
              "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-[13px] font-medium transition-colors motion-reduce:transition-none",
              props.drafting ? "bg-hover text-ink" : "text-ink hover:bg-hover",
            )}
          >
            <Icon name="pencil" class="text-ink-muted" />
            New task
          </BaseButton>
          <Show when={others().length > 0}>
            <ActionMenu
              label="Start a task with another agent"
              triggerClass="ui-button-frame ui-btn-ghost size-8 justify-center rounded-full"
              trigger={<Icon name="chevronDown" />}
              items={others().map((agent) => ({ value: agent.name, label: `New task with ${agent.label}`, icon: "chat" as const }))}
              onAction={(value) => props.onNew(value)}
            />
          </Show>
        </div>
        <div class="flex h-8 items-center gap-2 rounded-lg px-2 text-ink-muted transition-colors focus-within:bg-hover hover:bg-hover motion-reduce:transition-none">
          <Icon name="search" />
          <Input
            aria-label="Search tasks"
            placeholder="Search tasks"
            value={query()}
            onValueChange={(value) => setQuery(value)}
            class="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
          />
        </div>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <NeedsYouSection sessions={needsYou()} activeId={props.activeId} row={row} />
        <TaskSection title="Working" sessions={withStatus(["working"])} row={row} />
        <TaskSection title="Recent" sessions={withStatus(["unread", "idle"])} row={row} />
        <SettledSection sessions={withStatus(["settled"])} row={row} />
        <Show when={query().trim() && matching().length === 0}>
          <p class="px-2.5 pt-4 text-xs text-ink-subtle">No tasks match "{query().trim()}".</p>
        </Show>
      </div>
      <nav aria-label="Workspace" class="flex flex-col gap-px border-t border-line px-2 pt-2">
        <BaseButton
          aria-current={props.view === "connectors" ? "page" : undefined}
          onClick={(event) => props.onOpenView("connectors", event.currentTarget)}
          class={cls(
            "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[13px] font-medium transition-colors motion-reduce:transition-none",
            props.view === "connectors" ? "bg-hover text-ink" : "text-ink-muted hover:bg-hover hover:text-ink",
          )}
        >
          <Icon name="plug" class="text-ink-subtle" />
          <span class="min-w-0 flex-1 truncate">Connectors</span>
          <span class="shrink-0 text-xs text-ink-subtle tabular-nums">
            {connectedCount()}/{catalog().length}
          </span>
        </BaseButton>
      </nav>
      <WorkspaceFooter
        status={props.status}
        phase={props.phase}
        onReconnect={props.onReconnect}
        onOpenSettings={(opener) => props.onOpenView("settings", opener)}
      />
    </nav>
  )
}
