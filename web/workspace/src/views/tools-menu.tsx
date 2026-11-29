import type { AvailableCommand } from "@agentclientprotocol/sdk"
import { Icon } from "@loftbox/shared/ui/icon"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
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

export function ToolsMenu(props: { commands: readonly AvailableCommand[]; onSkill: (command: AvailableCommand) => void }) {
  const [open, setOpen] = createSignal(false)
  return (
    <Popover open={open()} onOpenChange={(next) => setOpen(next)}>
      <PopoverTrigger
        aria-label="Skills"
        class="ui-button-frame ui-btn-ghost inline-flex size-7 items-center justify-center rounded-full select-none"
      >
        <Icon name="book" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        class="flex max-h-[min(30rem,var(--available-height))] w-80 flex-col overflow-y-auto rounded-xl border border-line bg-raised p-1.5 text-ink shadow-pop transition-[opacity,scale] duration-(--motion-fast) origin-(--transform-origin) data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        <PopoverTitle class="sr-only">Skills</PopoverTitle>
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
      </PopoverContent>
    </Popover>
  )
}
