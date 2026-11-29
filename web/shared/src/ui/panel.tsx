import type { JSX } from "@solidjs/web"
import { cls } from "./cls.tsx"

export function Panel(props: { class?: string; children: JSX.Element }) {
  return (
    <div class={cls("flex min-h-0 min-w-0 flex-1 flex-col overflow-clip rounded-xl border border-line bg-surface", props.class)}>
      {props.children}
    </div>
  )
}
