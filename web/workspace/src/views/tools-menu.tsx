import type { AvailableCommand } from "@agentclientprotocol/sdk"
import type { Connector } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"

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

function ConnectorAction(props: { connector: Connector }) {
  const { connectors } = useLoftd()
  return (
    <Switch>
      <Match when={props.connector.state === "connected"}>
        <span class="inline-flex items-center gap-1 text-xs text-success">
          <Icon name="check" class="size-3.5" />
          Connected
        </span>
      </Match>
      <Match when={props.connector.state === "available"}>
        <Button size="xs" variant="secondary" aria-label={`Connect ${props.connector.name}`} onClick={() => connectors.connect(props.connector.id)}>
          Connect
        </Button>
      </Match>
      <Match when={props.connector.state === "connecting"}>
        <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted">
          <Spinner class="size-3" />
          Signing in…
        </span>
      </Match>
      <Match when={props.connector.state === "needs-admin"}>
        <Button size="xs" variant="secondary" aria-label={`Ask your admin for ${props.connector.name}`} onClick={() => connectors.requestAccess(props.connector.id)}>
          Ask admin
        </Button>
      </Match>
      <Match when={props.connector.state === "requested"}>
        <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
          <Icon name="check" class="size-3.5" />
          Asked
        </span>
      </Match>
    </Switch>
  )
}

function connectorHint(connector: Connector): string {
  switch (connector.state) {
    case "connecting":
      return "Finish signing in in the new browser tab"
    case "needs-admin":
      return "Not turned on for your workspace"
    case "requested":
      return "Your admin has been asked"
    default:
      return connector.description
  }
}

export function ToolsMenu(props: { commands: readonly AvailableCommand[]; onSkill: (command: AvailableCommand) => void }) {
  const { connectors } = useLoftd()
  const [open, setOpen] = createSignal(false)
  const [list, setList] = createSignal<readonly Connector[]>([])
  const refresh = () => {
    void connectors.list().then(setList)
  }
  refresh()
  useSubscription(() => connectors.subscribe(refresh))
  return (
    <Popover open={open()} onOpenChange={(next) => setOpen(next)}>
      <PopoverTrigger
        aria-label="Skills and connectors"
        class="ui-button-frame ui-btn-ghost inline-flex size-7 items-center justify-center rounded-full select-none"
      >
        <Icon name="plug" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        class="flex max-h-[min(30rem,var(--available-height))] w-80 flex-col overflow-y-auto rounded-xl border border-line bg-raised p-1.5 text-ink shadow-pop transition-[opacity,scale] duration-(--motion-fast) origin-(--transform-origin) data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        <PopoverTitle class="sr-only">Skills and connectors</PopoverTitle>
        <Show when={props.commands.length > 0}>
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
                        <span class="text-xs text-ink-subtle">{command.description}</span>
                      </span>
                    </BaseButton>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
        <section aria-label="Connectors" class="flex flex-col">
          <h3 class="px-2.5 pt-2 pb-1 text-xs font-medium text-ink-subtle">Connectors</h3>
          <ul class="flex flex-col">
            <For each={list()}>
              {(connector) => (
                <li class="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5">
                  <span class="grid size-6 shrink-0 place-items-center rounded-md bg-sunken text-xs font-semibold text-ink-muted" aria-hidden="true">
                    {connector.name.charAt(0)}
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="flex items-center gap-1.5 truncate text-[13px] font-medium">
                      {connector.name}
                      <Show when={connector.state === "needs-admin" || connector.state === "requested"}>
                        <Icon name="lock" class="size-3 text-ink-subtle" />
                      </Show>
                    </span>
                    <span class="truncate text-xs text-ink-subtle">{connectorHint(connector)}</span>
                  </span>
                  <ConnectorAction connector={connector} />
                </li>
              )}
            </For>
          </ul>
          <p class="border-t border-line px-2.5 pt-2 pb-1.5 text-xs text-ink-subtle">
            Your admin chooses which apps your workspace can use. New connections apply to tasks you start next.
          </p>
        </section>
      </PopoverContent>
    </Popover>
  )
}
