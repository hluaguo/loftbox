import type { JSX } from "@solidjs/web"
import { Icon, type IconName } from "./icon.tsx"

export function EmptyState(props: { icon: IconName; title: string; children?: JSX.Element }) {
  return (
    <div class="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <span class="grid size-10 place-items-center rounded-full bg-sunken text-ink-subtle">
        <Icon name={props.icon} class="size-5" />
      </span>
      <div class="text-sm font-medium text-ink">{props.title}</div>
      <div class="max-w-xs text-xs text-ink-subtle">{props.children}</div>
    </div>
  )
}
