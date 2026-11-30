import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/solid/menu"
import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"
import { cls } from "./cls.tsx"
import { Icon, type IconName } from "./icon.tsx"

export type MenuAction = {
  readonly value: string
  readonly label: string
  readonly description?: string
  readonly icon?: IconName
}

export function ActionMenu(props: {
  label: string
  trigger: JSX.Element
  items: readonly MenuAction[]
  onAction: (value: string) => void
  triggerClass?: string
  triggerRef?: (element: HTMLButtonElement) => void
  disabled?: boolean
}) {
  return (
    <Menu onAction={(value) => props.onAction(String(value))}>
      <MenuTrigger ref={props.triggerRef} disabled={props.disabled} aria-label={props.label} class={cls("inline-flex items-center", props.triggerClass)}>
        {props.trigger}
      </MenuTrigger>
      <MenuContent
        sideOffset={6}
        align="start"
        class="ui-popover-motion min-w-56 rounded-xl border border-edge bg-raised p-1 text-ink shadow-pop"
      >
        <For each={props.items}>
          {(item) => (
            <MenuItem
              value={item.value}
              class="flex cursor-default items-start gap-2 rounded-lg px-2 py-1 text-[13px]/5 transition-colors data-highlighted:bg-hover"
            >
              <Show when={item.icon}>{(name) => <Icon name={name()} class="mt-0.5 text-ink-muted" />}</Show>
              <span class="flex min-w-0 flex-col">
                <span class="font-medium">{item.label}</span>
                <Show when={item.description}>
                  <span class="text-xs text-ink-muted">{item.description}</span>
                </Show>
              </span>
            </MenuItem>
          )}
        </For>
      </MenuContent>
    </Menu>
  )
}
