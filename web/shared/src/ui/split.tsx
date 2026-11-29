import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/solid/resizable"
import type { JSX } from "@solidjs/web"
import { createSignal } from "solid-js"
import { cls } from "./cls.tsx"

export function SplitView(props: {
  main: JSX.Element
  side: JSX.Element
  sideOpen: boolean
  sideLabel: string
  animating?: boolean
  defaultSideSize?: number
  onSideOpenChange?: (open: boolean) => void
}) {
  const [sideSize, setSideSize] = createSignal(props.defaultSideSize ?? 44)
  const layout = () => (props.sideOpen ? [100 - sideSize(), sideSize()] : [100, 0])
  const closed = () => !props.sideOpen && !props.animating
  return (
    <Resizable
      data-animating={props.animating ? "" : undefined}
      class="group/split flex min-h-0 min-w-0 flex-1"
      layout={layout()}
      onLayoutChange={(next) => {
        const side = next[1] ?? 0
        if (side > 0) setSideSize(side)
        if ((side > 0) !== props.sideOpen) props.onSideOpenChange?.(side > 0)
      }}
    >
      <ResizablePanel
        minSize={30}
        class="flex min-h-0 min-w-0 flex-col group-data-animating/split:transition-[flex-basis] group-data-animating/split:duration-(--motion-base) group-data-animating/split:ease-(--motion-ease-move) motion-reduce:transition-none!"
      >
        {props.main}
      </ResizablePanel>
      <ResizableHandle
        aria-label={`Resize ${props.sideLabel}`}
        class="relative w-px shrink-0 bg-line transition-colors after:absolute after:inset-y-0 after:-inset-x-1.5 data-dragging:bg-accent data-hovering:bg-accent"
        hidden={!props.sideOpen}
      />
      <ResizablePanel
        minSize={24}
        collapsible
        data-panel="side"
        data-closed={closed() ? "" : undefined}
        inert={closed() ? "" : undefined}
        class={cls(
          "flex min-h-0 min-w-0 flex-col overflow-clip [contain:paint] group-data-animating/split:transition-[flex-basis] group-data-animating/split:duration-(--motion-base) group-data-animating/split:ease-(--motion-ease-move) motion-reduce:transition-none!",
          closed() && "max-w-0",
        )}
      >
        {props.side}
      </ResizablePanel>
    </Resizable>
  )
}
