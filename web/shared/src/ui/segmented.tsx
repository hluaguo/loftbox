import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control"
import { For } from "solid-js"
import { cls } from "./cls.tsx"

export type Segment = { readonly value: string; readonly label: string }
export type SegmentedDensity = "xs" | "sm" | "md" | "lg"

const densities: Record<SegmentedDensity, { readonly track: string; readonly item: string }> = {
  xs: { track: "h-6 p-0.5", item: "h-5 px-2 text-[11px]" },
  sm: { track: "h-7 p-0.5", item: "h-6 px-2 text-xs" },
  md: { track: "h-8 p-0.5", item: "h-7 px-3 text-[13px]" },
  lg: { track: "h-9.5 p-[3px]", item: "h-8 px-3 text-[13px]" },
}

export function Segmented(props: {
  label: string
  items: readonly Segment[]
  value: string
  onValueChange: (value: string) => void
  density?: SegmentedDensity
}) {
  const density = () => densities[props.density ?? "sm"]
  return (
    <SegmentedControl
      aria-label={props.label}
      value={props.value}
      onValueChange={(value) => {
        if (typeof value === "string") props.onValueChange(value)
      }}
      class={cls("relative isolate inline-flex items-center gap-0.5 rounded-full bg-segmented-track", density().track)}
    >
      <SegmentedControlIndicator class="absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-full border border-line bg-raised shadow-segmented transition-[left,top,width,height] duration-150 motion-reduce:transition-none" />
      <For each={props.items}>
        {(item) => (
          <SegmentedControlItem
            value={item.value}
            class={cls(
              "rounded-full font-medium text-ink-muted transition-[color,background-color,transform] duration-150 hover:text-ink active:scale-[0.98] data-checked:text-ink motion-reduce:transition-none motion-reduce:active:scale-100",
              density().item,
            )}
          >
            {item.label}
          </SegmentedControlItem>
        )}
      </For>
    </SegmentedControl>
  )
}
