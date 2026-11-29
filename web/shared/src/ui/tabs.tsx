import { Tabs as BaseTabs, TabsIndicator, TabsList, TabsPanel, TabsTab, TabsTabIcon } from "@ui-sdk/solid/tabs"
import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"
import { cls } from "./cls.tsx"
import { Icon, type IconName } from "./icon.tsx"

export const tabIndicatorClass =
  "ui-tab-indicator pointer-events-none absolute top-1/2 -z-10 h-7 -translate-y-1/2 rounded-lg bg-hover motion-reduce:transition-none"

export const tabClass =
  "relative inline-flex h-7 items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink data-selected:text-ink motion-reduce:transition-none"

export function SlidingTabIndicator() {
  return <TabsIndicator class={tabIndicatorClass} />
}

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
      <div class="flex h-12 shrink-0 items-center gap-2 px-3">
        <TabsList aria-label={props.label} class="relative isolate flex h-full items-center gap-1">
          <For each={props.items}>
            {(item) => (
              <TabsTab value={item.value} class={tabClass}>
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
          <SlidingTabIndicator />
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
