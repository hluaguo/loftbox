import type { AvailableCommand } from "@agentclientprotocol/sdk"
import { useDocumentEvent } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, For, onSettled, Show } from "solid-js"
import type { Connector } from "../state/connectors.ts"
import { fromAdmin, skillTitle } from "./tools-menu.tsx"

export function AvailableTools(props: {
  connectors: readonly Connector[]
  commands: readonly AvailableCommand[]
  onUseConnector: (connector: Connector) => void
  onUseSkill: (command: AvailableCommand) => void
}) {
  const [query, setQuery] = createSignal("")
  let root: HTMLDivElement | undefined
  let heading: HTMLHeadingElement | undefined
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(query().trim().toLowerCase()))
  const connectors = () => props.connectors.filter((connector) => matches(connector.name))
  const commands = () => props.commands.filter((command) => matches(skillTitle(command.name), command.description))
  onSettled(() => { heading?.focus() })
  useDocumentEvent("keydown", (event) => {
    if (event.key !== "Escape" || !query() || !(event.target instanceof Node) || !root?.contains(event.target)) return
    event.preventDefault()
    setQuery("")
  }, { capture: true })
  return (
    <div ref={(element) => { root = element }} class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-3xl px-6 pt-4 pb-12">
        <h1 ref={(element) => { heading = element }} tabindex="-1" class="text-xl font-semibold tracking-tight text-ink">Available tools</h1>
        <p class="mt-2 text-[13px] text-ink-muted">Connectors configured for your workspace and skills offered by your agent. Choose one to prepare a task.</p>
        <Input aria-label="Search available tools" placeholder="Search connectors and skills" value={query()} onValueChange={setQuery} class="mt-4 h-8 w-full rounded-lg border border-edge bg-raised px-3 text-[13px] text-ink placeholder:text-ink-muted" />
        <Show when={connectors().length === 0 && commands().length === 0}>
          <EmptyState icon="plug" title={query().trim() ? "No matches" : "No tools available"}>
            {query().trim() ? "Try another search." : "Configured connectors and agent skills will appear here. You can still start a task or use the desktop browser."}
          </EmptyState>
        </Show>
        <Show when={connectors().length > 0}>
          <section aria-label="Connectors" class="mt-6">
            <h2 class="text-sm font-medium text-ink">Connectors</h2>
            <p class="mt-1 text-xs text-ink-muted">Provided by your admin. Sign-in is managed by each connector.</p>
            <ul class="mt-3 divide-y divide-line">
              <For each={connectors()} keyed={(connector) => connector.name}>{(connector) => (
                <li class="flex flex-wrap items-center gap-3 py-3">
                  <span class="min-w-0 flex-1 break-words text-[13px] text-ink">{connector().name}</span>
                  <Show when={connector().loginUrl}>{(url) => <a class="text-xs text-ink underline" href={url()} target="_blank" rel="noopener noreferrer">Sign in to {connector().name}</a>}</Show>
                  <Button onClick={() => props.onUseConnector(connector())}>Use {connector().name}</Button>
                </li>
              )}</For>
            </ul>
          </section>
        </Show>
        <Show when={commands().length > 0}>
          <section aria-label="Skills" class="mt-6">
            <h2 class="text-sm font-medium text-ink">Skills</h2>
            <ul class="mt-3 divide-y divide-line">
              <For each={commands()} keyed={(command) => command.name}>{(command) => (
                <li class="flex items-start gap-3 py-3">
                  <div class="min-w-0 flex-1">
                    <h3 class="text-[13px] font-medium text-ink">{skillTitle(command().name)}</h3>
                    <p class="text-xs text-ink-muted">{command().description}</p>
                    <Show when={fromAdmin(command())}><p class="text-xs text-ink-muted">From your admin</p></Show>
                  </div>
                  <Button onClick={() => props.onUseSkill(command())}>Use {skillTitle(command().name)}</Button>
                </li>
              )}</For>
            </ul>
          </section>
        </Show>
      </div>
    </div>
  )
}
