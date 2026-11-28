import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import { For, Show } from "solid-js"
import { type StubRecord, stubRegistry } from "../stub.ts"
import { Icon } from "./icon.tsx"

export function StubNotice(props: { stubs?: readonly StubRecord[] }) {
  const stubs = () => props.stubs ?? stubRegistry()
  return (
    <Show when={stubs().length > 0}>
      <Popover>
        <PopoverTrigger class="inline-flex h-6 items-center gap-1.5 rounded-full border border-warning/35 bg-warning-soft px-2.5 text-[11px] font-medium text-warning transition-colors hover:border-warning">
          <Icon name="alert" class="size-3" />
          Prototype · {stubs().length} stubbed
        </PopoverTrigger>
        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={8}
          class="w-96 rounded-xl border border-line bg-raised p-4 text-ink shadow-pop"
        >
          <PopoverTitle class="text-sm font-semibold">Stubbed in this build</PopoverTitle>
          <p class="mt-1 text-xs text-ink-muted">
            Each item below is a stubbed() implementation behind a Loftd interface. Replace it with the live client to remove it from this list.
          </p>
          <ul class="mt-3 flex flex-col gap-2.5">
            <For each={stubs()}>
              {(stub) => (
                <li class="rounded-lg border border-line bg-sunken px-3 py-2">
                  <div class="text-xs font-semibold">{stub.label}</div>
                  <div class="mt-0.5 font-mono text-[11px] text-ink-subtle">{stub.id} → {stub.replaceWith}</div>
                </li>
              )}
            </For>
          </ul>
        </PopoverContent>
      </Popover>
    </Show>
  )
}
