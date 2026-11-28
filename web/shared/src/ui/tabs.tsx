import { Tabs as BaseTabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from "@ui-sdk/solid/tabs"
import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"
import { cls } from "./cls.tsx"
import { Icon, type IconName } from "./icon.tsx"

export const underlineTabClass =
  "relative inline-flex h-full items-center gap-1 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink data-selected:text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors data-selected:after:bg-ink motion-reduce:transition-none"

export type TabItem = {
  readonly value: string
  readonly label: string
  readonly icon?: IconName
  readonly keepMounted?: boolean
  readonly panel: () => JSX.Element
}

export function PaneTabs(props: {
  label: string
  items: readonly TabItem[]
  value: string
  onValueChange: (value: string) => void
  actions?: JSX.Element
  class?: string
}) {
  return (
    <BaseTabs
      value={props.value}
      onValueChange={(value) => {
        if (typeof value === "string") props.onValueChange(value)
      }}
      class={cls("flex min-h-0 flex-col", props.class)}
    >
      <div class="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <TabsList aria-label={props.label} class="flex h-full items-center gap-5">
          <For each={props.items}>
            {(item) => (
              <TabsTab value={item.value} class={underlineTabClass}>
                <Show when={item.icon}>
                  {(name) => (
                    <TabsTabIcon>
                      <Icon name={name()} class="size-3.5" />
                    </TabsTabIcon>
                  )}
                </Show>
                <span class="max-w-40 truncate">{item.label}</span>
              </TabsTab>
            )}
          </For>
        </TabsList>
        <div class="ms-auto flex items-center gap-1">{props.actions}</div>
      </div>
      <For each={props.items}>
        {(item) => (
          <TabsPanel value={item.value} keepMounted={item.keepMounted} class="hidden min-h-0 flex-1 flex-col data-selected:flex">
            {item.panel()}
          </TabsPanel>
        )}
      </For>
    </BaseTabs>
  )
}
