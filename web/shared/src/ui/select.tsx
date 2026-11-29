import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select"
import { For, Show } from "solid-js"
import { Icon } from "./icon.tsx"

export type Choice = { readonly value: string; readonly label: string; readonly description?: string }

export function ChoiceSelect(props: {
  label: string
  items: readonly Choice[]
  value: string
  disabled?: boolean
  onValueChange: (value: string) => void
}) {
  return (
    <Select
      items={props.items.map((item) => ({ value: item.value, label: item.label }))}
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (typeof value === "string") props.onValueChange(value)
      }}
    >
      <SelectLabel class="sr-only">{props.label}</SelectLabel>
      <SelectTrigger
        class="group/select inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[13px] text-ink-muted transition-colors hover:bg-hover hover:text-ink data-open:bg-hover data-open:text-ink"
      >
        <SelectValue />
        <Icon name="chevronDown" class="size-3.5 transition-transform duration-(--motion-fast) group-data-open/select:rotate-180 motion-reduce:transition-none" />
      </SelectTrigger>
      <SelectContent
        sideOffset={6}
        class="ui-popover-motion min-w-56 rounded-xl border border-edge bg-raised p-1 text-ink shadow-pop"
      >
        <For each={props.items}>
          {(item) => (
            <SelectItem
              value={item.value}
              class="group/item flex cursor-default items-start gap-2 rounded-lg px-2 py-1 text-[13px]/5 transition-colors data-highlighted:bg-hover"
            >
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="font-normal group-data-selected/item:font-medium">{item.label}</span>
                <Show when={item.description}>
                  <span class="text-xs text-ink-muted">{item.description}</span>
                </Show>
              </span>
              <SelectItemIndicator class="pt-0.5 text-accent">
                <span class="ui-icon-pop inline-flex">
                  <Icon name="check" />
                </span>
              </SelectItemIndicator>
            </SelectItem>
          )}
        </For>
      </SelectContent>
    </Select>
  )
}
