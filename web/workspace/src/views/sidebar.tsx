import type { AgentInfo, SessionSummary, WorkspaceStatus } from "@loftbox/shared/api"
import { StatusDot } from "@loftbox/shared/ui/badge"
import { cls } from "@loftbox/shared/ui/cls"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { ActionMenu } from "@loftbox/shared/ui/menu"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Input } from "@ui-sdk/solid/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import type { Attention } from "../state/workspace.ts"
import { formatBytes, relativeTime } from "./format.ts"

function StatusSlot(props: { attention: Attention }) {
  return (
    <span class="grid size-4 shrink-0 place-items-center">
      <Switch>
        <Match when={props.attention === "working"}>
          <Spinner class="size-3.5 text-accent" label="Working" />
        </Match>
        <Match when={props.attention === "needs-you"}>
          <span aria-hidden="true" class="size-2 rounded-full bg-warning" />
          <span class="sr-only">Needs you</span>
        </Match>
        <Match when={props.attention === "unread"}>
          <span aria-hidden="true" class="size-2 rounded-full bg-success" />
          <span class="sr-only">New result</span>
        </Match>
      </Switch>
    </span>
  )
}

function TaskRow(props: {
  session: SessionSummary
  active: boolean
  attention: Attention
  agentLabel: string | null
  onOpen: () => void
}) {
  return (
    <li>
      <BaseButton
        aria-current={props.active ? "page" : undefined}
        onClick={() => props.onOpen()}
        class={cls(
          "flex w-full items-center gap-2 rounded-lg py-1.5 ps-2 pe-2.5 text-start transition-colors motion-reduce:transition-none",
          props.active ? "bg-hover text-ink" : "text-ink-muted hover:bg-hover hover:text-ink",
        )}
      >
        <StatusSlot attention={props.attention} />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class={cls("truncate text-[13px]", (props.active || props.attention === "unread") && "font-medium text-ink")}>
            {props.session.title}
          </span>
          <Show when={props.agentLabel}>
            <span class="truncate text-xs text-ink-subtle">{props.agentLabel}</span>
          </Show>
        </span>
        <span class="shrink-0 text-xs text-ink-subtle tabular-nums">{relativeTime(props.session.updated)}</span>
      </BaseButton>
    </li>
  )
}

function TaskSection(props: {
  title: string
  sessions: readonly SessionSummary[]
  activeId: string | null
  attentionOf: (session: SessionSummary) => Attention
  agentLabel: (name: string) => string | null
  onOpen: (id: string) => void
}) {
  return (
    <Show when={props.sessions.length > 0}>
      <section aria-label={props.title} class="flex flex-col">
        <h2 class="px-2.5 pt-3 pb-1 text-xs font-medium text-ink-subtle">{props.title}</h2>
        <ul class="flex flex-col gap-px">
          <For each={props.sessions}>
            {(session) => (
              <TaskRow
                session={session}
                active={session.id === props.activeId}
                attention={props.attentionOf(session)}
                agentLabel={props.agentLabel(session.agent)}
                onOpen={() => props.onOpen(session.id)}
              />
            )}
          </For>
        </ul>
      </section>
    </Show>
  )
}

function WorkspaceFooter(props: { status: WorkspaceStatus | null }) {
  const starting = () => !props.status?.ready
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Workspace details"
        class="flex h-10 w-full items-center gap-2 border-t border-line px-4 text-start text-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
      >
        <Show when={starting()} fallback={<Icon name="monitor" class="size-3.5" />}>
          <StatusDot tone="warning" pulse />
        </Show>
        <span class="truncate">{starting() ? "Starting workspace…" : "Workspace"}</span>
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
                <StatusDot tone={status().ready ? "success" : "warning"} />
                {status().ready ? (status().busy ? "Working" : "Ready") : "Starting"}
              </dd>
              <dt class="text-ink-subtle">Browser</dt>
              <dd class="text-ink">{status().desktop.ok ? "Available" : "Unavailable"}</dd>
              <dt class="text-ink-subtle">Storage</dt>
              <dd class="text-ink tabular-nums">
                {formatBytes(status().disk.usedBytes)} of {formatBytes(status().disk.totalBytes)} used
              </dd>
            </dl>
          )}
        </Show>
        <p class="mt-3 text-xs text-ink-muted">Files and the browser stay here between visits.</p>
      </PopoverContent>
    </Popover>
  )
}

export function Sidebar(props: {
  agents: readonly AgentInfo[]
  sessions: readonly SessionSummary[]
  activeId: string | null
  drafting: boolean
  status: WorkspaceStatus | null
  attentionOf: (session: SessionSummary) => Attention
  onOpen: (id: string) => void
  onNew: (agent: string | null) => void
}) {
  const [query, setQuery] = createSignal("")
  const defaultAgent = () => props.agents.find((a) => a.default) ?? props.agents[0]
  const others = () => props.agents.filter((a) => a.name !== defaultAgent()?.name)
  const agentLabel = (name: string) => (name === defaultAgent()?.name ? null : (props.agents.find((a) => a.name === name)?.label ?? name))
  const matching = () => {
    const q = query().trim().toLowerCase()
    return q ? props.sessions.filter((s) => s.title.toLowerCase().includes(q)) : props.sessions
  }
  const inSection = (attention: readonly Attention[]) => matching().filter((s) => attention.includes(props.attentionOf(s)))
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
        <TaskSection
          title="Needs you"
          sessions={inSection(["needs-you"])}
          activeId={props.activeId}
          attentionOf={props.attentionOf}
          agentLabel={agentLabel}
          onOpen={props.onOpen}
        />
        <TaskSection
          title="Working"
          sessions={inSection(["working"])}
          activeId={props.activeId}
          attentionOf={props.attentionOf}
          agentLabel={agentLabel}
          onOpen={props.onOpen}
        />
        <TaskSection
          title="Recent"
          sessions={inSection(["unread", null])}
          activeId={props.activeId}
          attentionOf={props.attentionOf}
          agentLabel={agentLabel}
          onOpen={props.onOpen}
        />
        <Show when={query().trim() && matching().length === 0}>
          <p class="px-2.5 pt-4 text-xs text-ink-subtle">No tasks match "{query().trim()}".</p>
        </Show>
      </div>
      <WorkspaceFooter status={props.status} />
    </nav>
  )
}
