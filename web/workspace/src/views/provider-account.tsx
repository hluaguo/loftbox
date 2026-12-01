import type { AccountAction, AgentInfo, ProviderUsageWindow } from "@loftbox/shared/api"
import { Button } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { LiveStatus } from "@loftbox/shared/ui/status"
import { useDocumentEvent } from "@loftbox/shared/effects"
import { Meter, MeterIndicator, MeterTrack, MeterValue } from "@ui-sdk/solid/meter"
import { createSignal, For, Show } from "solid-js"
import type { SignInState } from "../state/workspace.ts"

const subscriptionUrl = "https://chatgpt.com/#settings/Usage"

function prettyPlan(plan: string): string {
  return plan.split(/[_-]/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ")
}

function windowLabel(window: ProviderUsageWindow): string {
  if (window.id === "individual") return "Individual credit limit"
  const minutes = window.windowMinutes
  if (!minutes) return window.id === "primary" ? "Usage limit" : "Additional limit"
  if (minutes === 7 * 24 * 60) return "Weekly limit"
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day limit`
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`
  return `${minutes}-minute limit`
}

function dateLabel(value: string | undefined): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date)
}

function UsageMeter(props: { agent: string; window: ProviderUsageWindow }) {
  const label = () => windowLabel(props.window)
  const reset = () => dateLabel(props.window.resetsAt)
  return (
    <Meter
      value={props.window.usedPercent}
      aria-label={`${props.agent} ${label().toLowerCase()}`}
      getValueLabel={(value) => `${Math.round(value)}% used`}
      class="flex min-w-0 flex-col gap-1.5"
    >
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="font-medium text-ink">{label()}</span>
        <MeterValue class="font-medium tabular-nums text-ink">{Math.round(props.window.usedPercent)}% used</MeterValue>
      </div>
      <MeterTrack class="h-1.5 overflow-hidden rounded-full bg-line">
        <MeterIndicator
          class={cls("h-full rounded-full", props.window.usedPercent >= 100 ? "bg-danger" : props.window.usedPercent >= 80 ? "bg-warning" : "bg-accent")}
        />
      </MeterTrack>
      <Show when={reset()}>
        {(value) => <span class="text-xs/5 text-ink-muted">Resets {value()}</span>}
      </Show>
    </Meter>
  )
}

export function ProviderAccountDetails(props: {
  agent: AgentInfo
  state: SignInState | undefined
  working?: boolean
  onAction: (action: AccountAction) => void
}) {
  const [confirming, setConfirming] = createSignal(false)
  const account = () => props.agent.providerAccount
  const usage = () => account()?.usage
  const busy = () => props.state?.busy === true || props.state?.accountAction !== undefined
  let disconnect: HTMLButtonElement | undefined
  const cancel = () => {
    setConfirming(false)
    queueMicrotask(() => disconnect?.focus())
  }

  useDocumentEvent("keydown", (event) => {
    if (event.key !== "Escape" || !confirming()) return
    event.preventDefault()
    cancel()
  }, { capture: true })

  return (
    <Show
      when={account()?.state === "signed-in"}
      fallback={
        <Show when={!props.state?.busy && account()?.state !== "signed-out"}>
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sunken px-3 py-2">
            <p class="text-xs/5 text-ink-muted">
              {props.agent.connected ? "ChatGPT account status is not available yet." : "Couldn't check your ChatGPT account."}
            </p>
            <Button size="sm" variant="secondary" disabled={busy()} onClick={() => props.onAction("account.refresh")}>Check account</Button>
          </div>
        </Show>
      }
    >
      <div class="flex flex-col gap-3 rounded-lg border border-line bg-sunken p-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-xs text-ink-muted">Connected ChatGPT account</span>
            <span class="text-[13px] font-medium break-all text-ink">{account()?.email || "ChatGPT"}</span>
            <Show when={account()?.workspace}>{(workspace) => <span class="text-xs text-ink-muted">{workspace()}</span>}</Show>
          </div>
          <Show when={account()?.plan}>
            {(plan) => <span class="rounded-md bg-accent-soft px-2 py-1 text-xs font-medium text-accent-ink">ChatGPT {prettyPlan(plan())}</span>}
          </Show>
        </div>
        <div class="border-t border-line pt-3">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-medium text-ink">Subscription usage</h4>
            <Button size="xs" variant="ghost" icon="refresh" disabled={busy()} onClick={() => props.onAction("account.refresh")}>
              {props.state?.accountAction === "account.refresh" ? "Refreshing…" : "Refresh usage"}
            </Button>
          </div>
          <Show
            when={usage() && !usage()?.unavailable && (usage()?.windows.length ?? 0) > 0}
            fallback={<p class="text-xs/5 text-ink-muted">{usage()?.unavailable ? "ChatGPT didn't report usage. Your account is still connected." : "No subscription limits reported for this account."}</p>}
          >
            <div class="grid gap-3 sm:grid-cols-2">
              <For each={usage()?.windows}>{(window) => <UsageMeter agent={props.agent.label} window={window} />}</For>
            </div>
          </Show>
          <Show when={dateLabel(usage()?.checkedAt)}>
            {(value) => <p class="mt-2 text-xs text-ink-subtle">Checked {value()}</p>}
          </Show>
        </div>
        <Show
          when={confirming()}
          fallback={
            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <a
                href={subscriptionUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[13px] font-medium"
              >
                Manage subscription <Icon name="external" />
              </a>
              <Button size="sm" variant="ghost" ref={(element) => { disconnect = element }} disabled={busy() || props.working} onClick={() => setConfirming(true)}>Disconnect</Button>
            </div>
          }
        >
          <div class="flex flex-col gap-2 border-t border-line pt-3">
            <p class="text-xs/5 text-ink">Disconnect {props.agent.label} from ChatGPT? Your saved tasks stay here. You'll need to connect an account before sending new prompts.</p>
            <div ref={(element) => queueMicrotask(() => element.querySelector<HTMLButtonElement>("button")?.focus())} class="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={cancel}>Cancel</Button>
              <Button size="sm" variant="danger" disabled={busy() || props.working} onClick={() => { cancel(); props.onAction("account.logout") }}>Disconnect account</Button>
            </div>
          </div>
        </Show>
        <Show when={props.working}>
          <p class="text-xs/5 text-ink-muted">Disconnect is available when {props.agent.label} finishes its active tasks.</p>
        </Show>
        <Show when={props.state?.accountAction === "account.logout"}>
          <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted"><Spinner class="size-3.5" /> Disconnecting…</span>
          <LiveStatus message="Disconnecting ChatGPT account." />
        </Show>
      </div>
    </Show>
  )
}
