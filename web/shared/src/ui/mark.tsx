import { cls } from "./cls.tsx"
import { Icon } from "./icon.tsx"

export function Mark(props: { class?: string }) {
  return (
    <span aria-hidden="true" class={cls("grid size-6 shrink-0 place-items-center rounded-lg bg-ink text-surface", props.class)}>
      <Icon name="spark" class="size-3.5" />
    </span>
  )
}
