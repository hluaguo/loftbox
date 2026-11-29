import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import type { JSX } from "@solidjs/web"
import { createSignal, Show } from "solid-js"
import { cls } from "./cls.tsx"
import { Icon } from "./icon.tsx"

export type ClassifiedError = {
  readonly summary: string
  readonly details?: string
  readonly retryable: boolean
}

const transportSignals = ["econnrefused", "econnreset", "etimedout", "failed to fetch", "websocket", "network error", "timed out"]

const technicalSignals = ["\n    at ", "node:", "json-rpc", "http 50", "status 5"]

const cleanLimit = 160

function matched(raw: string, signals: readonly string[]): boolean {
  const lower = raw.toLowerCase()
  return signals.some((signal) => lower.includes(signal))
}

export function classifyError(raw: string): ClassifiedError {
  if (matched(raw, transportSignals)) return { summary: "Couldn't reach your workspace right now.", details: raw, retryable: true }
  const trimmed = raw.trim()
  if (matched(raw, technicalSignals) || trimmed.length > cleanLimit) {
    return { summary: "Something went wrong while working on this step.", details: raw, retryable: true }
  }
  return { summary: trimmed, retryable: false }
}

export function ErrorNotice(props: {
  message: JSX.Element
  description?: JSX.Element
  details?: string
  actions?: JSX.Element
  class?: string
}) {
  const [open, setOpen] = createSignal(false)
  return (
    <div role="alert" class={cls("ui-enter flex items-start gap-2.5 rounded-xl border border-line bg-raised p-3", props.class)}>
      <Icon name="alert" class="mt-0.5 text-danger" />
      <div class="min-w-0 flex-1">
        <div class="text-[13px]/5 break-words text-ink">{props.message}</div>
        <Show when={props.description}>
          {(description) => <div class="mt-1 text-xs/5 text-ink-muted">{description()}</div>}
        </Show>
        <Show when={props.actions || props.details}>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            {props.actions}
            <Show when={props.details}>
              {(details) => (
                <Collapsible open={open()} onOpenChange={setOpen} class="contents">
                  <CollapsibleTrigger class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium select-none">
                    <Icon name="chevronRight" class={cls("size-3.5 transition-transform duration-150 motion-reduce:transition-none", open() && "rotate-90")} />
                    {open() ? "Hide details" : "Details"}
                  </CollapsibleTrigger>
                  <CollapsiblePanel class="ui-collapsible-panel w-full basis-full pt-1">
                    <pre class="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap text-ink-muted">
                      {details()}
                    </pre>
                  </CollapsiblePanel>
                </Collapsible>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
