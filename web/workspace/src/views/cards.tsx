import type { ToolCall } from "@agentclientprotocol/sdk"
import type { Connector } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import type { JSX } from "@solidjs/web"
import { createSignal, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"

export type Card = { readonly kind: "connect"; readonly connector: string } | { readonly kind: "handoff"; readonly reason: string }

export function cardOf(call: ToolCall): Card | null {
  const card = call["_meta"]?.["loftbox/card"]
  if (typeof card !== "object" || card === null) return null
  const kind = Reflect.get(card, "kind")
  if (kind === "connect") return { kind, connector: String(Reflect.get(card, "connector")) }
  if (kind === "handoff") return { kind, reason: String(Reflect.get(card, "reason")) }
  return null
}

export function connectorOf(call: ToolCall): string | null {
  const card = cardOf(call)
  return card?.kind === "connect" ? card.connector : null
}

export function handoffOf(call: ToolCall): string | null {
  const card = cardOf(call)
  return card?.kind === "handoff" ? card.reason : null
}

function CardShell(props: { icon: JSX.Element; title: string; children: JSX.Element; label: string; action?: JSX.Element }) {
  return (
    <section aria-label={props.label} class="flex items-start gap-3 rounded-xl border border-line bg-raised p-3">
      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-sm font-semibold text-ink-muted">{props.icon}</span>
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="text-[13px] font-medium text-ink">{props.title}</span>
        <span class="text-xs/5 text-ink-muted">{props.children}</span>
      </div>
      <Show when={props.action}>
        <div class="flex shrink-0 items-center self-center">{props.action}</div>
      </Show>
    </section>
  )
}

export function ConnectCard(props: { connector: string; agent: string; status: ToolCall["status"] }) {
  const { connectors } = useLoftd()
  const [connector, setConnector] = createSignal<Connector | null>(null)
  const refresh = () => {
    void connectors.list().then((all) => setConnector(all.find((c) => c.id === props.connector) ?? null))
  }
  useSubscription(() => {
    refresh()
    return connectors.subscribe(refresh)
  })
  const name = () => connector()?.name ?? props.connector
  const state = () => (props.status === "completed" ? "connected" : (connector()?.state ?? "available"))
  return (
    <CardShell
      label={`Connect ${name()}`}
      icon={name().charAt(0)}
      title={
        state() === "connected"
          ? `${name()} connected`
          : state() === "needs-admin" || state() === "requested"
            ? `${name()} isn't turned on for your workspace`
            : `Connect ${name()} to continue`
      }
      action={
        <Switch>
          <Match when={state() === "available"}>
            <Button size="sm" variant="primary" icon="external" onClick={() => connectors.connect(props.connector)}>
              Connect
            </Button>
          </Match>
          <Match when={state() === "connecting"}>
            <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted">
              <Spinner class="size-3.5" />
              Signing in…
            </span>
          </Match>
          <Match when={state() === "needs-admin"}>
            <Button size="sm" variant="secondary" onClick={() => connectors.requestAccess(props.connector)}>
              Ask admin
            </Button>
          </Match>
          <Match when={state() === "requested"}>
            <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
              <Icon name="check" class="size-3.5" />
              Asked
            </span>
          </Match>
          <Match when={state() === "connected"}>
            <Icon name="check" class="size-4 text-success" />
          </Match>
        </Switch>
      }
    >
      <Switch fallback={`${props.agent} needs your ${name()} account. You sign in with ${name()}; ${props.agent} never sees your password.`}>
        <Match when={state() === "connecting"}>Finish signing in in the new browser tab. {props.agent} continues by itself.</Match>
        <Match when={state() === "connected"}>{props.status === "completed" ? `${props.agent} is using it for this task.` : `${props.agent} is continuing.`}</Match>
        <Match when={state() === "needs-admin"}>Your admin decides which apps your workspace can use.</Match>
        <Match when={state() === "requested"}>Your admin has been asked. You can keep working on something else.</Match>
      </Switch>
    </CardShell>
  )
}

export function HandoffCard(props: { reason: string; agent: string; status: ToolCall["status"]; control: boolean; onTakeControl: () => void }) {
  const done = () => props.status === "completed"
  return (
    <CardShell
      label="Your turn on the desktop"
      icon={<Icon name="hand" />}
      title={done() ? "You handed the desktop back" : props.control ? "You're using the desktop" : "Your turn on the desktop"}
      action={
        <Show when={!done() && !props.control}>
          <Button size="sm" variant="primary" icon="hand" onClick={() => props.onTakeControl()}>
            Take control
          </Button>
        </Show>
      }
    >
      {done()
        ? `${props.agent} is continuing.`
        : props.control
          ? `${props.reason} Hand it back when you're done.`
          : `${props.reason} ${props.agent} waits and won't see what you type.`}
    </CardShell>
  )
}

const TOOL_NAMES: Record<string, string> = {
  web_search: "Web search",
  web_fetch: "Web page reading",
  code_execution: "Running code on the provider",
  file_search: "Provider file search",
  remote_mcp: "Remote apps through the provider",
  mcp_servers: "Remote apps through the provider",
}

export type Blocked = { readonly id: string; readonly title: string; readonly description: string; readonly askable: boolean }

export function blockedBy(message: string): Blocked | null {
  const tool = /\b(web_search|web_fetch|code_execution|file_search|remote_mcp|mcp_servers)\b.*not allowed/.exec(message)?.[1]
  if (tool) {
    return {
      id: `tool:${tool}`,
      title: `${TOOL_NAMES[tool] ?? tool} isn't turned on for your workspace`,
      description: "Your admin decides which tools your workspace can use. You can ask for it, or tell the agent to do it another way.",
      askable: true,
    }
  }
  if (/loftbox_budget/.test(message)) {
    const reset = /resets? (?:at|on) ([^.]+)/.exec(message)?.[1]
    return {
      id: "budget",
      title: "Spending limit reached",
      description: reset ? `Work resumes ${reset}. Your admin can raise the limit sooner.` : "Your admin can raise the limit.",
      askable: true,
    }
  }
  return null
}

export function BlockedNotice(props: { blocked: Blocked; details: string }) {
  const { connectors } = useLoftd()
  const [asked, setAsked] = createSignal(false)
  return (
    <ErrorNotice
      message={props.blocked.title}
      description={props.blocked.description}
      details={props.details}
      actions={
        <Show when={props.blocked.askable}>
          <Show
            when={!asked()}
            fallback={
              <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
                <Icon name="check" class="size-3.5" />
                Asked your admin
              </span>
            }
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setAsked(true)
                void connectors.requestAccess(props.blocked.id)
              }}
            >
              Ask admin
            </Button>
          </Show>
        </Show>
      }
    />
  )
}
