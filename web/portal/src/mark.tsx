import { Icon } from "@loftbox/shared/ui/icon"

export function ProductMark() {
  return (
    <h1 class="flex items-center gap-2 text-lg font-semibold tracking-tight text-ink">
      <span class="grid size-7 place-items-center rounded-lg bg-accent text-on-accent">
        <Icon name="spark" class="size-4" />
      </span>
      Loftbox
    </h1>
  )
}
