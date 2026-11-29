import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import type { JSX } from "@solidjs/web"
import { cls } from "./cls.tsx"
import { Icon } from "./icon.tsx"

export function Disclosure(props: {
  summary: JSX.Element
  children: JSX.Element
  defaultOpen?: boolean
  class?: string
}) {
  return (
    <Collapsible defaultOpen={props.defaultOpen} class={cls("group/disclosure", props.class)}>
      <CollapsibleTrigger class="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-start text-[13px] text-ink-muted transition-colors hover:bg-hover hover:text-ink">
        <Icon
          name="chevronRight"
          class="size-3.5 transition-transform duration-150 group-data-open/disclosure:rotate-90 motion-reduce:transition-none"
        />
        <span class="min-w-0 flex-1">{props.summary}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel class="ui-collapsible-panel ps-6 pt-1">{props.children}</CollapsiblePanel>
    </Collapsible>
  )
}
