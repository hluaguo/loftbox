import { desktopControlPhase, type DesktopControlPhase, type WorkspaceEntry } from "@loftbox/shared/api"
import { useStickToBottom, useSubscription } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon } from "@loftbox/shared/ui/icon"
import { PaneTabs } from "@loftbox/shared/ui/tabs"
import { FileInput, FileInputTrigger } from "@ui-sdk/solid/file-input"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, For, Show, untrack } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { fileName, formatBytes, relativeTime } from "./format.ts"

export type SideTab = "desktop" | "files" | "terminal"

const MONO_CHAR_WIDTH = 7.3
const MONO_LINE_HEIGHT = 20

type DesktopPaneProps = {
  readonly agent: string
  readonly agentBusy: boolean
  readonly wanted: boolean
  readonly attempt: number
  readonly control: DesktopControlPhase
  readonly onTake: () => void
  readonly onHandBack: () => void
  readonly onViewerControl: (phase: DesktopControlPhase) => void
}

function DesktopPane(props: DesktopPaneProps) {
  const { desktop } = useLoftd()
  let frame: HTMLIFrameElement | undefined
  const holder = () => props.control === "held"
  const line = () => {
    if (holder()) return `You're in control. ${props.agent} can look but won't click or type.`
    if (props.control === "refused") return "Someone else is controlling this desktop."
    return props.agentBusy ? `Watching ${props.agent} work` : `${props.agent}'s desktop`
  }
  useSubscription(() => {
    const listener = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (frame !== undefined && event.source !== frame.contentWindow) return
      const phase = desktopControlPhase(event.data)
      if (phase !== null) props.onViewerControl(phase)
    }
    window.addEventListener("message", listener)
    return () => window.removeEventListener("message", listener)
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div
        class={cls(
          "flex h-10 shrink-0 items-center gap-2 border-b border-line px-3 text-xs",
          holder() ? "bg-warning-soft text-warning" : "text-ink-muted",
        )}
      >
        <Icon name={holder() ? "hand" : "eye"} class="size-3.5" />
        <span class="flex-1 truncate">{line()}</span>
        <Button
          size="sm"
          variant={holder() ? "primary" : "secondary"}
          icon={holder() ? "check" : "hand"}
          onClick={() => (holder() ? props.onHandBack() : props.onTake())}
        >
          {holder() ? `Hand back to ${props.agent}` : "Take control"}
        </Button>
      </div>
      <div class="relative min-h-0 flex-1 bg-sunken">
        <iframe
          ref={(element) => {
            frame = element
          }}
          title="Workspace desktop"
          src={desktop.viewerUrl(props.wanted, props.attempt)}
          class="absolute inset-0 size-full border-0"
        />
      </div>
      <p class="border-t border-line px-3 py-1 text-xs text-ink-subtle">
        The desktop's browser is separate from your own — sign-ins stay inside your workspace.
      </p>
    </div>
  )
}

function recent(entry: WorkspaceEntry): boolean {
  return Date.now() - Date.parse(entry.modified) < 10 * 60_000
}

type RemovalFailure = { readonly path: string; readonly details: string }

type FileListProps = {
  readonly label: string
  readonly entries: readonly WorkspaceEntry[]
  readonly highlight: string | null
  readonly confirmingPath: string | null
  readonly class?: string
  readonly onOpen: (path: string) => void
  readonly onNavigate: (path: string) => void
  readonly onAskDelete: (path: string) => void
  readonly onKeep: () => void
  readonly onDelete: (entry: WorkspaceEntry) => void
}

function FileList(props: FileListProps) {
  const { files } = useLoftd()
  return (
    <ul aria-label={props.label} class={cls("p-2", props.class)}>
      <For each={props.entries}>
        {(entry) => (
          <li
            class={cls(
              "group flex items-center gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-hover",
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
                  onClick={() => (entry.kind === "dir" ? props.onNavigate(entry.path) : props.onOpen(entry.path))}
                >
                  {fileName(entry.path)}
                </BaseButton>
                <Show when={recent(entry)}>
                  <Badge tone="accent">New</Badge>
                </Show>
              </span>
              <span class="text-xs text-ink-subtle">
                <Show when={entry.kind === "dir"} fallback={<>{formatBytes(entry.size)} · {relativeTime(entry.modified)}</>}>
                  Folder
                </Show>
              </span>
            </span>
            <Show
              when={entry.kind === "file"}
              fallback={<Icon name="chevronRight" class="size-4 shrink-0 text-ink-subtle" />}
            >
              <Show
                when={props.confirmingPath === entry.path}
                fallback={
                  <span class="flex shrink-0 items-center gap-1">
                    <a
                      href={files.downloadUrl(entry.path)}
                      download={fileName(entry.path)}
                      aria-label={`Download ${entry.path}`}
                      class="ui-button-frame ui-btn-ghost grid size-7 place-items-center rounded-full opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
                    >
                      <Icon name="download" />
                    </a>
                    <IconButton
                      icon="close"
                      label={`Delete ${entry.path}`}
                      size="sm"
                      class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                      onClick={() => props.onAskDelete(entry.path)}
                    />
                  </span>
                }
              >
                <span class="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  <span class="text-xs text-ink-muted">Delete {fileName(entry.path)}?</span>
                  <Button size="xs" variant="danger" aria-label={`Confirm delete ${entry.path}`} onClick={() => props.onDelete(entry)}>
                    Delete
                  </Button>
                  <Button size="xs" variant="ghost" aria-label={`Keep ${entry.path}`} onClick={() => props.onKeep()}>
                    Keep
                  </Button>
                </span>
              </Show>
            </Show>
          </li>
        )}
      </For>
    </ul>
  )
}

function joinPath(directory: string, name: string): string {
  return directory.length === 0 ? name : `${directory}/${name}`
}

function parentOf(path: string): string {
  const index = path.lastIndexOf("/")
  return index < 0 ? "" : path.slice(0, index)
}

function FilesPane(props: { highlight: string | null; onOpen: (path: string) => void; taskFiles?: readonly string[] }) {
  const { files } = useLoftd()
  const initial = untrack(() => parentOf(props.highlight ?? ""))
  const [current, setCurrent] = createSignal(initial)
  const [entries, setEntries] = createSignal<readonly WorkspaceEntry[]>([])
  const [confirmingPath, setConfirmingPath] = createSignal<string | null>(null)
  const [failure, setFailure] = createSignal<RemovalFailure | null>(null)
  let directory = initial
  let request = 0
  const crumbs = () => {
    const path = current()
    if (path.length === 0) return []
    const segments = path.split("/")
    return segments.map((label, index) => ({ label, path: segments.slice(0, index + 1).join("/") }))
  }
  const load = async (path: string, token: number) => {
    try {
      const listed = await files.listDir(path)
      if (token === request) setEntries(listed)
    } catch (error) {
      void error
    }
  }
  const refresh = () => {
    request += 1
    void load(directory, request)
  }
  refresh()
  useSubscription(() => files.subscribe(refresh))
  const navigate = (path: string) => {
    if (path === directory) return
    directory = path
    setCurrent(path)
    setConfirmingPath(null)
    setFailure(null)
    refresh()
  }
  const outputs = () => {
    const wanted = new Set(props.taskFiles ?? [])
    return entries().filter((entry) => wanted.has(entry.path))
  }
  const others = () => {
    const wanted = new Set(props.taskFiles ?? [])
    return entries().filter((entry) => !wanted.has(entry.path))
  }
  const grouped = () => outputs().length > 0
  const askDelete = (path: string) => {
    setFailure(null)
    setConfirmingPath(path)
  }
  const keep = () => {
    setConfirmingPath(null)
    setFailure(null)
  }
  const remove = (entry: WorkspaceEntry) => {
    setConfirmingPath(null)
    setFailure(null)
    files.remove(entry.path).then(
      () => undefined,
      (error: unknown) => setFailure({ path: entry.path, details: error instanceof Error ? error.message : String(error) }),
    )
  }
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <nav aria-label="Files" class="flex min-w-0 flex-1 items-center text-xs">
          <button
            type="button"
            aria-current={current().length === 0 ? "page" : undefined}
            class={cls(
              "shrink-0 rounded-lg px-1 py-0.5 hover:bg-hover",
              current().length === 0 ? "font-medium text-ink" : "text-ink-muted hover:text-ink",
            )}
            onClick={() => navigate("")}
          >
            Your files
          </button>
          <For each={crumbs()}>
            {(crumb, index) => (
              <>
                <Icon name="chevronRight" class="size-3 shrink-0 text-ink-subtle" />
                <button
                  type="button"
                  aria-current={index() === crumbs().length - 1 ? "page" : undefined}
                  title={crumb.path}
                  class={cls(
                    "min-w-0 max-w-32 truncate rounded-lg px-1 py-0.5 hover:bg-hover",
                    index() === crumbs().length - 1 ? "font-medium text-ink" : "text-ink-muted hover:text-ink",
                  )}
                  onClick={() => navigate(crumb.path)}
                >
                  {crumb.label}
                </button>
              </>
            )}
          </For>
        </nav>
        <span class="hidden shrink-0 text-xs text-ink-subtle tabular-nums sm:inline">
          {entries().length} {entries().length === 1 ? "item" : "items"}
        </span>
        <FileInput
          aria-label="Upload files"
          multiple
          class="shrink-0"
          value={[]}
          onValueChange={(picked) => {
            for (const file of picked) void files.put(joinPath(directory, file.name), file)
          }}
        >
          <FileInputTrigger class="ui-button-frame ui-btn-secondary inline-flex h-7 items-center gap-1 rounded-full px-3 text-[13px] font-medium select-none">
            <Icon name="upload" class="size-3.5" />
            Upload files
          </FileInputTrigger>
        </FileInput>
      </div>
      <Show when={failure()}>
        {(failed) => (
          <div class="px-2 pt-2">
            <ErrorNotice message={`Couldn't delete ${fileName(failed().path)}`} details={failed().details} />
          </div>
        )}
      </Show>
      <Show
        when={entries().length > 0}
        fallback={
          <EmptyState icon="folder" title={current().length > 0 ? "This folder is empty" : "No files yet"}>
            {current().length > 0
              ? "Upload files here, or ask your agent to save something in this folder."
              : "Files you upload or your agent creates show up here."}
          </EmptyState>
        }
      >
        <Show
          when={grouped()}
          fallback={
            <FileList
              label="Workspace files"
              entries={entries()}
              highlight={props.highlight}
              confirmingPath={confirmingPath()}
              class="min-h-0 flex-1 overflow-y-auto"
              onOpen={props.onOpen}
              onNavigate={navigate}
              onAskDelete={askDelete}
              onKeep={keep}
              onDelete={remove}
            />
          }
        >
          <div class="min-h-0 flex-1 overflow-y-auto">
            <section class="flex flex-col gap-1 pt-2">
              <h2 class="px-4 text-xs font-medium text-ink-subtle">This task's outputs</h2>
              <FileList
                label="This task's outputs"
                entries={outputs()}
                highlight={props.highlight}
                confirmingPath={confirmingPath()}
                onOpen={props.onOpen}
                onNavigate={navigate}
                onAskDelete={askDelete}
                onKeep={keep}
                onDelete={remove}
              />
            </section>
            <Show when={others().length > 0}>
              <section class="flex flex-col gap-1 pt-2">
                <h2 class="px-4 text-xs font-medium text-ink-subtle">Other workspace files</h2>
                <FileList
                  label="Other workspace files"
                  entries={others()}
                  highlight={props.highlight}
                  confirmingPath={confirmingPath()}
                  onOpen={props.onOpen}
                  onNavigate={navigate}
                  onAskDelete={askDelete}
                  onKeep={keep}
                  onDelete={remove}
                />
              </section>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  )
}

function TerminalPane() {
  const { terminal } = useLoftd()
  const [output, setOutput] = createSignal("")
  const [line, setLine] = createSignal("")
  const [connected, setConnected] = createSignal(true)
  const [scroller, setScroller] = createSignal<HTMLPreElement>()
  const session = terminal.open(
    (text) => setOutput((prev) => prev + text),
    () => setConnected(false),
  )
  let observer: ResizeObserver | undefined
  const fit = (element: HTMLElement) => {
    const cols = Math.max(20, Math.floor(element.clientWidth / MONO_CHAR_WIDTH))
    const rows = Math.max(5, Math.floor(element.clientHeight / MONO_LINE_HEIGHT))
    session.resize(cols, rows)
  }
  const watch = (element: HTMLDivElement) => {
    fit(element)
    observer?.disconnect()
    observer = new ResizeObserver(() => fit(element))
    observer.observe(element)
  }
  useSubscription(() => () => {
    observer?.disconnect()
    session.close()
  })
  useStickToBottom(scroller, output)
  return (
    <div ref={watch} class="flex min-h-0 flex-1 flex-col bg-sunken font-mono text-xs/5 text-ink">
      <Show when={!connected()}>
        <ErrorNotice class="m-2" message="Disconnected from the terminal." />
      </Show>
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
  desktopWanted: boolean
  desktopAttempt: number
  desktopControl: DesktopControlPhase
  onTakeDesktop: () => void
  onHandBackDesktop: () => void
  onViewerControl: (phase: DesktopControlPhase) => void
  taskFiles?: readonly string[]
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
          panel: () => (
            <DesktopPane
              agent={props.agent}
              agentBusy={props.agentBusy}
              wanted={props.desktopWanted}
              attempt={props.desktopAttempt}
              control={props.desktopControl}
              onTake={props.onTakeDesktop}
              onHandBack={props.onHandBackDesktop}
              onViewerControl={props.onViewerControl}
            />
          ),
        },
        { value: "files", label: "Files", icon: "folder", panel: () => <FilesPane highlight={props.highlightFile} onOpen={props.onOpenFile} taskFiles={props.taskFiles} /> },
        { value: "terminal", label: "Terminal", icon: "terminal", keepMounted: true, panel: () => <TerminalPane /> },
      ]}
    />
  )
}
