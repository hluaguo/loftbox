import type { AvailableCommand } from "@agentclientprotocol/sdk"
import { Icon } from "@loftbox/shared/ui/icon"
import { cls } from "@loftbox/shared/ui/cls"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import type { Connector } from "../state/connectors.ts"
import { createSignal, For, Show } from "solid-js"

export function skillTitle(name: string): string {
  const words = name.replace(/[-_]+/g, " ").trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function fromAdmin(command: AvailableCommand): boolean {
  const meta = command["_meta"]
  return meta?.["loftbox/source"] === "admin"
}

export const SKILL_PREFIX = /^\/[\w-]+(?:\s|$)/

export function skillName(text: string): string | null {
  return /^\/([\w-]+)(?:\s|$)/.exec(text)?.[1] ?? null
}

export function withoutSkill(text: string): string {
  return text.replace(SKILL_PREFIX, "")
}

export function skillIn(text: string, commands: readonly AvailableCommand[]): AvailableCommand | null {
  const name = skillName(text)
  return (name && commands.find((c) => c.name === name)) || null
}

export type ConnectorMenu = {
  readonly connectors: readonly Connector[]
  readonly onBrowse: (opener: HTMLElement | undefined) => void
}

export function ToolsMenu(props: {
  commands: readonly AvailableCommand[]
  showLabel?: boolean
  tools?: ConnectorMenu
  onSkill: (command: AvailableCommand) => void
  onConnector?: (connector: Connector) => void
}) {
  let trigger: HTMLButtonElement | undefined
  const [open, setOpen] = createSignal(false)
  return (
    <Popover open={open()} onOpenChange={(next) => setOpen(next)}>
      <PopoverTrigger
        ref={(element: HTMLButtonElement) => {
          trigger = element
        }}
        aria-label="Skills and connectors"
        title="Skills and connectors"
        class={cls("ui-button-frame ui-btn-ghost inline-flex size-7 shrink-0 items-center justify-center rounded-lg select-none", props.showLabel && "@min-[640px]/composer:w-auto @min-[640px]/composer:gap-2 @min-[640px]/composer:px-2")}
      >
        <Icon name="book" />
        <Show when={props.showLabel}><span class="hidden text-[13px] @min-[640px]/composer:inline">Skills & connectors</span></Show>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        class="ui-popover-motion flex max-h-[min(30rem,var(--available-height))] w-80 flex-col overflow-y-auto rounded-xl border border-edge bg-raised p-1 text-ink shadow-pop"
      >
        <PopoverTitle class="sr-only">Skills and connectors</PopoverTitle>
        <Show
          when={props.commands.length > 0}
          fallback={
            <section aria-label="Skills" class="flex flex-col gap-1 px-2.5 pt-2 pb-2.5">
              <h3 class="text-[13px] font-medium text-ink">No skills yet.</h3>
              <p class="text-xs text-ink-muted">Skills come from your agent, so they appear here once it offers one.</p>
            </section>
          }
        >
          <section aria-label="Skills" class="flex flex-col">
            <h3 class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-ink-subtle">Skills</h3>
            <ul class="flex flex-col">
              <For each={props.commands}>
                {(command) => (
                  <li>
                    <BaseButton
                      class="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-start transition-colors hover:bg-hover motion-reduce:transition-none"
                      onClick={() => {
                        props.onSkill(command)
                        setOpen(false)
                      }}
                    >
                      <Icon name="book" class="mt-0.5 text-ink-muted" />
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="flex items-center gap-1.5 text-[13px] font-medium">
                          {skillTitle(command.name)}
                          <Show when={fromAdmin(command)}>
                            <span class="text-xs font-normal text-ink-subtle">· From your admin</span>
                          </Show>
                        </span>
                        <span class="text-xs text-ink-muted">{command.description}</span>
                      </span>
                    </BaseButton>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
        <Show when={props.tools}>
          {(menu) => (
            <>
              <Show when={menu().connectors.length > 0}>
                <section aria-label="Connectors" class="mt-1 flex flex-col border-t border-line pt-1">
                  <h3 class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-ink-subtle">Connectors</h3>
                  <ul class="flex flex-col">
                    <For each={menu().connectors}>
                      {(connector) => (
                        <li>
                          <BaseButton
                            class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-[13px] font-medium transition-colors hover:bg-hover motion-reduce:transition-none"
                            onClick={() => {
                              props.onConnector?.(connector)
                              setOpen(false)
                            }}
                          >
                            <Icon name="plug" class="text-ink-muted" />
                            {connector.name}
                          </BaseButton>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </Show>
              <div class="mt-1 flex flex-col border-t border-line pt-1">
                <BaseButton
                  class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-[13px] text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
                  onClick={() => {
                    setOpen(false)
                    menu().onBrowse(trigger)
                  }}
                >
                  <Icon name="plug" />
                  Browse available tools
                </BaseButton>
              </div>
            </>
          )}
        </Show>
      </PopoverContent>
    </Popover>
  )
}
