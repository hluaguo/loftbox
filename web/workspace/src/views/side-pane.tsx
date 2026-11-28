import type { WorkspaceEntry } from "@loftbox/shared/api"
import { useStickToBottom, useSubscription } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { Icon } from "@loftbox/shared/ui/icon"
import { PaneTabs } from "@loftbox/shared/ui/tabs"
import { FileInput, FileInputTrigger } from "@ui-sdk/solid/file-input"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, For, Show } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { formatBytes, relativeTime } from "./format.ts"

export type SideTab = "desktop" | "files" | "terminal"

function DesktopPane(props: { agent: string; agentBusy: boolean; control: boolean; onControl: (control: boolean) => void }) {
  const { desktop } = useLoftd()
  const control = () => props.control
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div
        class={cls(
          "flex h-10 shrink-0 items-center gap-2 border-b border-line px-3 text-xs",
          control() ? "bg-warning-soft text-warning" : "text-ink-muted",
        )}
      >
        <Icon name={control() ? "hand" : "eye"} class="size-3.5" />
        <span class="flex-1 truncate">
          {control()
            ? `You're in control. ${props.agent} can look but won't click or type.`
            : props.agentBusy
              ? `Watching ${props.agent} work`
              : `${props.agent}'s browser`}
        </span>
        <Button size="sm" variant={control() ? "primary" : "secondary"} icon={control() ? "check" : "hand"} onClick={() => props.onControl(!control())}>
          {control() ? `Hand back to ${props.agent}` : "Take control"}
        </Button>
      </div>
      <div class="relative min-h-0 flex-1 bg-sunken">
        <iframe title="Workspace desktop" src={desktop.viewerUrl(control())} class="absolute inset-0 size-full border-0" />
      </div>
    </div>
  )
}

function recent(entry: WorkspaceEntry): boolean {
  return Date.now() - Date.parse(entry.modified) < 10 * 60_000
}

function FilesPane(props: { highlight: string | null; onOpen: (path: string) => void }) {
  const { files } = useLoftd()
  const [entries, setEntries] = createSignal<readonly WorkspaceEntry[]>([])
  const refresh = () => {
    void files.list().then(setEntries)
  }
  refresh()
  useSubscription(() => files.subscribe(refresh))
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <span class="text-xs text-ink-muted">
          {entries().length} {entries().length === 1 ? "file" : "files"}
        </span>
        <FileInput
          aria-label="Upload files"
          multiple
          value={[]}
          onValueChange={(picked) => {
            for (const file of picked) void files.put(file.name, file)
          }}
        >
          <FileInputTrigger class="ui-button-frame ui-btn-secondary inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium select-none">
            <Icon name="upload" class="size-3.5" />
            Upload files
          </FileInputTrigger>
        </FileInput>
      </div>
      <Show when={entries().length > 0} fallback={<EmptyState icon="folder" title="No files yet">Files you upload or your agent creates show up here.</EmptyState>}>
        <ul aria-label="Workspace files" class="min-h-0 flex-1 overflow-y-auto p-2">
          <For each={entries()}>
            {(entry) => (
              <li
                class={cls(
                  "group flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors hover:bg-hover",
                  entry.path === props.highlight && "bg-accent-soft",
                )}
              >
                <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-ink-muted">
                  <Icon name={entry.kind === "dir" ? "folder" : "file"} />
                </span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="flex items-center gap-2">
                    <BaseButton
                      aria-label={`Open ${entry.path}`}
                      class="truncate text-start text-sm text-ink hover:underline"
                      onClick={() => props.onOpen(entry.path)}
                    >
                      {entry.path}
                    </BaseButton>
                    <Show when={recent(entry)}>
                      <Badge tone="accent">New</Badge>
                    </Show>
                  </span>
                  <span class="text-xs text-ink-subtle">
                    {formatBytes(entry.size)} · {relativeTime(entry.modified)}
                  </span>
                </span>
                <a
                  href={files.downloadUrl(entry.path)}
                  download={entry.path.split("/").at(-1)}
                  aria-label={`Download ${entry.path}`}
                  class="grid size-7 place-items-center rounded-full text-ink-muted opacity-0 transition hover:bg-hover hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <Icon name="download" />
                </a>
                <IconButton
                  icon="close"
                  label={`Delete ${entry.path}`}
                  size="sm"
                  class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => void files.remove(entry.path)}
                />
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}

function TerminalPane() {
  const { terminal } = useLoftd()
  const [output, setOutput] = createSignal("")
  const [line, setLine] = createSignal("")
  const [scroller, setScroller] = createSignal<HTMLPreElement>()
  const session = terminal.open((text) => setOutput((prev) => prev + text))
  useSubscription(() => () => session.close())
  useStickToBottom(scroller, output)
  return (
    <div class="flex min-h-0 flex-1 flex-col bg-sunken font-mono text-xs/5 text-ink">
      <pre ref={setScroller} class="min-h-0 flex-1 overflow-y-auto px-3 pt-3 whitespace-pre-wrap">
        {output()}
      </pre>
      <form
        class="flex items-center gap-2 border-t border-line px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          session.write(`${line()}\r`)
          setLine("")
        }}
      >
        <span aria-hidden="true" class="text-ink-subtle">›</span>
        <Input
          aria-label="Terminal input"
          autocomplete="off"
          spellcheck={false}
          value={line()}
          onValueChange={(value) => setLine(value)}
          class="min-w-0 flex-1 bg-transparent outline-none"
        />
      </form>
    </div>
  )
}

export function SidePane(props: {
  tab: SideTab
  onTab: (tab: SideTab) => void
  onClose: () => void
  agent: string
  agentBusy: boolean
  highlightFile: string | null
  onOpenFile: (path: string) => void
  control: boolean
  onControl: (control: boolean) => void
}) {
  return (
    <PaneTabs
      label="Workspace"
      class="h-full bg-surface"
      value={props.tab}
      onValueChange={(value) => props.onTab(value as SideTab)}
      actions={<IconButton icon="close" label="Close panel" size="sm" onClick={() => props.onClose()} />}
      items={[
        {
          value: "desktop",
          label: "Desktop",
          icon: "monitor",
          keepMounted: true,
          panel: () => <DesktopPane agent={props.agent} agentBusy={props.agentBusy} control={props.control} onControl={props.onControl} />,
        },
        { value: "files", label: "Files", icon: "folder", panel: () => <FilesPane highlight={props.highlightFile} onOpen={props.onOpenFile} /> },
        { value: "terminal", label: "Terminal", icon: "terminal", keepMounted: true, panel: () => <TerminalPane /> },
      ]}
    />
  )
}
