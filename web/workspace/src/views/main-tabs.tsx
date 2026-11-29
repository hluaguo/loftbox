import { cls } from "@loftbox/shared/ui/cls"
import { Icon } from "@loftbox/shared/ui/icon"
import { SlidingTabIndicator, underlineTabClass } from "@loftbox/shared/ui/tabs"
import type { JSX } from "@solidjs/web"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/solid/tabs"
import { createSignal, For, Show } from "solid-js"
import { type CiteSelection, FilePreview } from "./file-preview.tsx"
import { fileFormat, fileName } from "./format.ts"

function scrollTab(element: HTMLElement): void {
  element.scrollIntoView({ block: "nearest", inline: "nearest" })
}

export const TASK_TAB = "task"
export const VIEW_TAB = "view"

export function MainTabs(props: {
  title: string
  files: readonly string[]
  active: string
  onActive: (tab: string) => void
  onClose: (path: string) => void
  onShowInFiles: (path: string) => void
  actions: JSX.Element
  task: JSX.Element
  view?: { readonly label: string; readonly body: JSX.Element } | undefined
  leading?: JSX.Element
  onAskToRevise?: (path: string) => void
  onCite?: (cite: CiteSelection) => void
}) {
  const [tabIds, setTabIds] = createSignal<Record<string, string>>({})
  const elements = new Map<string, HTMLElement>()
  const scrollSelected = () =>
    queueMicrotask(() => {
      for (const element of elements.values()) if (element.isConnected && element.hasAttribute("data-selected")) scrollTab(element)
    })
  const remember = (value: string) => (element: HTMLElement) => {
    elements.set(value, element)
    queueMicrotask(() => {
      const id = element.id
      if (id.length !== 0) setTabIds((current) => (current[value] === id ? current : { ...current, [value]: id }))
      if (element.hasAttribute("data-selected")) scrollTab(element)
    })
  }
  const namedBy = () => tabIds()[props.active]
  return (
    <main aria-labelledby={namedBy()} class="flex min-h-0 flex-1 flex-col">
      <Tabs
        value={props.active}
        onValueChange={(value) => {
          if (typeof value !== "string") return
          props.onActive(value)
          scrollSelected()
        }}
        class="flex min-h-0 flex-1 flex-col"
      >
        <header class="flex h-12 shrink-0 items-center gap-2 border-b border-line ps-1 pe-4">
          {props.leading}
          <div class="flex h-full min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <TabsList aria-label="Open in this task" class="relative flex h-full w-max shrink-0 items-center gap-1">
              <TabsTab value={TASK_TAB} ref={remember(TASK_TAB)} class={cls(underlineTabClass, "max-w-40 ps-3 pe-3")}>
                <Icon name="chat" class="size-3.5 shrink-0" />
                <span class="truncate">{props.title}</span>
              </TabsTab>
              <For each={props.files}>
                {(path) => (
                  <div class="group/tab flex h-full shrink-0 items-center">
                    <TabsTab
                      value={path}
                      ref={remember(path)}
                      class={cls(underlineTabClass, "max-w-40 ps-3")}
                      onKeyDown={(event: KeyboardEvent) => {
                        if (event.key !== "Delete" && event.key !== "Backspace") return
                        props.onClose(path)
                        scrollSelected()
                      }}
                      onAuxClick={(event: MouseEvent) => {
                        if (event.button !== 1) return
                        props.onClose(path)
                        scrollSelected()
                      }}
                    >
                      <span aria-hidden="true" class="rounded-lg bg-sunken px-1 text-[10px] font-semibold tracking-wide text-ink-muted">{fileFormat(path).tag}</span>
                      <span class="truncate">{fileName(path)}</span>
                    </TabsTab>
                    <BaseButton
                      aria-label={`Close ${fileName(path)}`}
                      onClick={() => {
                        props.onClose(path)
                        scrollSelected()
                      }}
                      class="ms-1 me-1 grid size-6 place-items-center rounded-full text-ink-muted opacity-0 transition hover:bg-hover hover:text-ink group-hover/tab:opacity-100 group-has-data-selected/tab:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
                    >
                      <Icon name="close" class="size-3" />
                    </BaseButton>
                  </div>
                )}
              </For>
              <Show when={props.view}>
                {(view) => (
                  <TabsTab value={VIEW_TAB} ref={remember(VIEW_TAB)} class={cls(underlineTabClass, "max-w-40 ps-3 pe-3")}>
                    <span class="truncate">{view().label}</span>
                  </TabsTab>
                )}
              </Show>
              <SlidingTabIndicator />
            </TabsList>
          </div>
          <div class="flex shrink-0 items-center gap-2">{props.actions}</div>
        </header>
        <TabsPanel value={TASK_TAB} keepMounted class="hidden min-h-0 flex-1 flex-col data-selected:flex">
          {props.task}
        </TabsPanel>
        <Show when={props.view}>
          {(view) => (
            <TabsPanel value={VIEW_TAB} class="hidden min-h-0 flex-1 flex-col data-selected:flex">
              {view().body}
            </TabsPanel>
          )}
        </Show>
        <For each={props.files}>
          {(path) => (
            <TabsPanel
              value={path}
              class="hidden min-h-0 flex-1 flex-col data-selected:flex"
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Escape") props.onActive(TASK_TAB)
              }}
            >
              <FilePreview
                path={path}
                onShowInFiles={() => props.onShowInFiles(path)}
                onAskToRevise={props.onAskToRevise}
                onCite={props.onCite}
              />
            </TabsPanel>
          )}
        </For>
      </Tabs>
    </main>
  )
}
