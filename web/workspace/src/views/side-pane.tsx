import { desktopControlPhase, HttpError, type DesktopControlPhase, type TerminalSession, type WorkspaceEntry } from "@loftbox/shared/api"
import { useStickToBottom, useSubscription, useTrackedEffect } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { PaneTabs } from "@loftbox/shared/ui/tabs"
import { FileInput, FileInputTrigger } from "@ui-sdk/solid/file-input"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Input } from "@ui-sdk/solid/input"
import { createMemo, createSignal, For, Show, untrack } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { fileName, formatBytes, relativeTime } from "./format.ts"

export type SideTab = "desktop" | "files" | "terminal"

const MONO_CHAR_WIDTH = 7.3
const MONO_LINE_HEIGHT = 20
const MAX_TERMINAL_CHARS = 256 * 1024

type DesktopPaneProps = {
  readonly agent: string
  readonly agentBusy: boolean
  readonly wanted: boolean
  readonly attempt: number
  readonly control: DesktopControlPhase
  readonly waking?: boolean
  readonly error?: string | null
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
    if (props.waking) return "Starting desktop…"
    if (props.control === "refused") return "Someone else is controlling this desktop."
    return props.agentBusy ? `Watching ${props.agent} work` : `${props.agent}'s desktop`
  }
  useSubscription(() => {
    const listener = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (frame === undefined || event.source !== frame.contentWindow) return
      const phase = desktopControlPhase(event.data, props.wanted ? props.attempt : undefined)
      if (phase !== null && (props.wanted || phase === "watching")) props.onViewerControl(phase)
    }
    window.addEventListener("message", listener)
    return () => window.removeEventListener("message", listener)
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div
        class={cls(
          "flex h-10 shrink-0 items-center gap-2 px-4 text-xs transition-colors motion-reduce:transition-none",
          holder() ? "bg-warning-soft text-warning" : "text-ink-muted",
        )}
      >
        <Icon name={holder() ? "hand" : "eye"} class="size-3.5" />
        <span class="flex-1 truncate">{line()}</span>
        <Button
          size="sm"
          variant={holder() ? "primary" : "secondary"}
          icon={holder() ? "check" : "hand"}
          disabled={props.waking && !holder()}
          onClick={() => (holder() ? props.onHandBack() : props.onTake())}
        >
          {holder() ? `Hand back to ${props.agent}` : props.waking ? "Starting…" : props.error ? "Retry" : "Take control"}
        </Button>
      </div>
      <Show when={props.error}>
        {(error) => <ErrorNotice class="mx-3 mb-2" message="Couldn't start the desktop." details={error()} />}
      </Show>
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
      <p class="px-4 py-2 text-xs text-ink-muted">
        The desktop's browser is separate from your own — sign-ins stay inside your workspace.
      </p>
    </div>
  )
}

function recent(entry: WorkspaceEntry): boolean {
  return Date.now() - Date.parse(entry.modified) < 10 * 60_000
}

type FileFailure = { readonly path: string; readonly details: string }

const FILE_PAGE = 40

type FileListProps = {
  readonly label: string
  readonly entries: readonly WorkspaceEntry[]
  readonly filter: string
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
  const [limit, setLimit] = createSignal(FILE_PAGE)
  const [focusedPath, setFocusedPath] = createSignal<string | undefined>()
  useTrackedEffect(() => props.filter, () => { setLimit(FILE_PAGE) })
  const visible = createMemo(() => {
    if (props.entries.length <= limit()) return props.entries
    const rows = props.entries.slice(0, limit())
    const pinned = new Set([props.highlight, props.confirmingPath, focusedPath()].filter(Boolean))
    for (const entry of rows) pinned.delete(entry.path)
    for (let index = limit(); pinned.size && index < props.entries.length; index++) {
      const entry = props.entries[index]
      if (entry && pinned.delete(entry.path)) rows.push(entry)
    }
    return rows
  })
  let focusPath: string | undefined
  const showMore = () => {
    const shown = new Set(visible().map((entry) => entry.path))
    focusPath = props.entries.slice(limit(), limit() + FILE_PAGE).find((entry) => !shown.has(entry.path))?.path
    setLimit(limit() + FILE_PAGE)
  }
  return (
    <ul
      aria-label={props.label}
      class={cls("p-2", props.class)}
      onFocusIn={(event) => setFocusedPath(event.target.closest<HTMLElement>("[data-file-path]")?.dataset.filePath)}
      onFocusOut={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedPath(undefined) }}
    >
      <For each={visible()} keyed={(entry) => entry.path}>
        {(entry) => {
          let rowButton: HTMLButtonElement | undefined
          let deleteButton: HTMLButtonElement | undefined
          let restoring = false
          return (
            <li data-file-path={entry().path} class={cls("group flex flex-col rounded-lg transition-colors hover:bg-hover focus-within:bg-hover motion-reduce:transition-none", entry().path === props.highlight && "bg-accent-soft")}>
              <div class="flex min-w-0 items-center">
                <BaseButton
                  ref={(element) => {
                    rowButton = element
                    if (focusPath === entry().path) {
                      focusPath = undefined
                      queueMicrotask(() => element.focus())
                    }
                  }}
                  aria-label={`Open ${entry().path}`}
                  class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-start"
                  onClick={() => (entry().kind === "dir" ? props.onNavigate(entry().path) : props.onOpen(entry().path))}
                >
                  <span class="grid size-5 shrink-0 place-items-center text-ink-subtle">
                    <Icon name={entry().kind === "dir" ? "folder" : "file"} />
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink">
                      <span class="truncate">{fileName(entry().path)}</span>
                      <Show when={recent(entry())}><Badge tone="accent">New</Badge></Show>
                    </span>
                    <span class="text-xs text-ink-muted">
                      <Show when={entry().kind === "dir"} fallback={<>{formatBytes(entry().size)} · {relativeTime(entry().modified)}</>}>Folder</Show>
                    </span>
                  </span>
                  <Show when={entry().kind === "dir"}><Icon name="chevronRight" class="size-4 shrink-0 text-ink-subtle" /></Show>
                </BaseButton>
                <Show when={entry().kind === "file" && props.confirmingPath !== entry().path}>
                  <span class="flex shrink-0 items-center gap-1 pe-2">
                    <a
                      href={files.downloadUrl(entry().path)}
                      download={fileName(entry().path)}
                      aria-label={`Download ${entry().path}`}
                      class="ui-button-frame ui-btn-ghost grid size-7 place-items-center rounded-lg opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
                    >
                      <Icon name="download" />
                    </a>
                    <IconButton
                      icon="close"
                      label={`Delete ${entry().path}`}
                      size="sm"
                      class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                      ref={(element) => {
                        deleteButton = element
                        if (restoring) { restoring = false; queueMicrotask(() => (deleteButton ?? rowButton)?.focus()) }
                      }}
                      onClick={() => props.onAskDelete(entry().path)}
                    />
                  </span>
                </Show>
              </div>
              <Show when={entry().kind === "file" && props.confirmingPath === entry().path}>
                <div class="flex flex-wrap items-center justify-end gap-2 px-2 pb-2">
                  <span class="min-w-0 flex-1 break-words text-xs text-ink-muted">Delete {fileName(entry().path)}?</span>
                  <Button size="xs" variant="danger" aria-label={`Confirm delete ${entry().path}`} onClick={() => props.onDelete(entry())}>Delete</Button>
                  <Button size="xs" variant="ghost" aria-label={`Keep ${entry().path}`} ref={(element) => queueMicrotask(() => element.focus())} onClick={() => { restoring = true; props.onKeep() }}>Keep</Button>
                </div>
              </Show>
            </li>
          )
        }}
      </For>
      <Show when={visible().length < props.entries.length}>
        <li><Button size="sm" variant="ghost" aria-label={`Show more files in ${props.label}`} onClick={showMore}>Show more files</Button></li>
      </Show>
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

type Upload = { readonly path: string; readonly file: File }

function FilesPane(props: { highlight: string | null; highlightAttempt?: number; visible: boolean; onOpen: (path: string) => void; taskFiles?: readonly string[] }) {
  const { files } = useLoftd()
  const initial = untrack(() => parentOf(props.highlight ?? ""))
  const [current, setCurrent] = createSignal(initial)
  const [entries, setEntries] = createSignal<readonly WorkspaceEntry[]>([])
  const [filter, setFilter] = createSignal("")
  const [loading, setLoading] = createSignal(true)
  const [listError, setListError] = createSignal<string | null>(null)
  const [confirmingPath, setConfirmingPath] = createSignal<string | null>(null)
  const [failure, setFailure] = createSignal<FileFailure | null>(null)
  const [uploading, setUploading] = createSignal(false)
  const [selectedFiles, setSelectedFiles] = createSignal<File[]>([])
  const [conflicts, setConflicts] = createSignal<readonly Upload[]>([])
  const [uploadFailures, setUploadFailures] = createSignal<readonly FileFailure[]>([])
  let directory = initial
  let request = 0
  let watching: string | null = null
  let unsubscribe: (() => void) | undefined
  let live = true
  const crumbs = () => {
    const path = current()
    if (path.length === 0) return []
    const segments = path.split("/")
    return segments.map((label, index) => ({ label, path: segments.slice(0, index + 1).join("/") }))
  }
  const load = async (path: string, token: number) => {
    try {
      const listed = await files.listDir(path)
      if (token !== request) return
      setEntries(listed)
      setListError(null)
    } catch (error) {
      if (token !== request) return
      setEntries([])
      setListError(error instanceof Error ? error.message : String(error))
    } finally {
      if (token === request) setLoading(false)
    }
  }
  const refresh = () => {
    if (watching === null) return
    if (untrack(() => entries().length) === 0) setLoading(true)
    setListError(null)
    void load(directory, ++request)
  }
  const syncWatch = (visible: boolean) => {
    const next = visible ? directory : null
    if (watching === next) return
    unsubscribe?.()
    unsubscribe = undefined
    request += 1
    watching = next
    if (next !== null) {
      unsubscribe = files.subscribe(refresh, next)
      refresh()
    }
  }
  useSubscription(() => () => {
    live = false
    request += 1
    unsubscribe?.()
  })
  useTrackedEffect(() => props.visible, syncWatch)
  const navigate = (path: string) => {
    if (path === directory) return
    directory = path
    setFilter("")
    setCurrent(path)
    setConfirmingPath(null)
    setFailure(null)
    setEntries([])
    setListError(null)
    setLoading(true)
    syncWatch(props.visible)
  }
  useTrackedEffect(() => [props.highlight, props.highlightAttempt] as const, ([path]) => {
    if (path !== null) {
      setFilter("")
      navigate(parentOf(path))
    }
  })
  const matching = createMemo(() => {
    const query = filter().toLowerCase()
    return query ? entries().filter((entry) => fileName(entry.path).toLowerCase().includes(query)) : entries()
  })
  const wanted = createMemo(() => new Set(props.taskFiles ?? []))
  const outputs = createMemo(() => wanted().size ? matching().filter((entry) => wanted().has(entry.path)) : [])
  const others = createMemo(() => outputs().length ? matching().filter((entry) => !wanted().has(entry.path)) : matching())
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
      (error: unknown) => {
        if (live) setFailure({ path: entry.path, details: error instanceof Error ? error.message : String(error) })
      },
    )
  }
  const upload = async (jobs: readonly Upload[], overwrite = false) => {
    if (uploading()) return
    setUploading(true)
    const paths = new Set(jobs.map((job) => job.path))
    setUploadFailures((previous) => previous.filter((failed) => !paths.has(failed.path)))
    try {
      for (const job of jobs) {
        if (!live) break
        try {
          await files.put(job.path, job.file, overwrite)
        } catch (error) {
          if (!live) break
          if (!overwrite && error instanceof HttpError && error.status === 412) setConflicts((previous) => [...previous, job])
          else setUploadFailures((previous) => [...previous, { path: job.path, details: error instanceof Error ? error.message : String(error) }])
        }
      }
    } finally {
      if (live) {
        setUploading(false)
        setSelectedFiles([])
      }
    }
  }
  const dropConflict = (job: Upload) => setConflicts((previous) => previous.filter((item) => item !== job))
  const replace = (job: Upload) => {
    if (uploading()) return
    dropConflict(job)
    void upload([job], true)
  }
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 px-3">
        <nav aria-label="Files" class="flex min-w-0 flex-1 items-center text-xs">
          <BaseButton
            type="button"
            aria-current={current().length === 0 ? "page" : undefined}
            class={cls(
              "shrink-0 rounded-lg px-1 py-0.5 hover:bg-hover",
              current().length === 0 ? "font-medium text-ink" : "text-ink-muted hover:text-ink",
            )}
            onClick={() => navigate("")}
          >
            Your files
          </BaseButton>
          <For each={crumbs()}>
            {(crumb, index) => (
              <>
                <Icon name="chevronRight" class="size-3 shrink-0 text-ink-subtle" />
                <BaseButton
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
                </BaseButton>
              </>
            )}
          </For>
        </nav>
        <Show when={!loading() && !listError()}>
          <span class="hidden shrink-0 text-xs text-ink-muted tabular-nums sm:inline">
            {entries().length} {entries().length === 1 ? "item" : "items"}
          </span>
        </Show>
        <FileInput
          aria-label="Upload files"
          multiple
          disabled={uploading()}
          class="shrink-0"
          value={selectedFiles()}
          onValueChange={(picked, details) => {
            setSelectedFiles(picked)
            if (details.added.length > 0) void upload(details.added.map((file) => ({ path: joinPath(directory, file.name), file })))
          }}
        >
          <FileInputTrigger class="ui-button-frame ui-btn-secondary inline-flex h-7 items-center gap-1 rounded-lg px-3 text-[13px] font-medium select-none">
            <Icon name="upload" class="size-3.5" />
            Upload files
          </FileInputTrigger>
        </FileInput>
      </div>
      <Show when={entries().length > FILE_PAGE || filter()}>
        <Input aria-label="Filter files in this folder" placeholder="Filter files in this folder" value={filter()} onValueChange={setFilter} class="mx-3 mb-1 h-8 shrink-0 rounded-lg border border-edge bg-raised px-2 text-[13px] text-ink" />
      </Show>
      <Show when={uploading()}>
        <output class="flex shrink-0 items-center gap-2 px-4 py-2 text-xs text-ink-muted">
          <Spinner /> Uploading files…
        </output>
      </Show>
      <For each={conflicts()}>
        {(job) => (
          <div class="px-2 pt-2">
            <ErrorNotice
              message={`Replace ${job.path}?`}
              description="A file with this name already exists. Replacing it will overwrite the existing file."
              actions={
                <>
                  <Button size="sm" variant="danger" disabled={uploading()} aria-label={`Replace ${job.path}`} onClick={() => replace(job)}>Replace</Button>
                  <Button size="sm" variant="ghost" aria-label={`Keep existing ${job.path}`} onClick={() => dropConflict(job)}>Keep existing</Button>
                </>
              }
            />
          </div>
        )}
      </For>
      <For each={uploadFailures()}>
        {(failed) => (
          <div class="px-2 pt-2">
            <ErrorNotice message={`Couldn't upload ${failed.path}`} details={failed.details} />
          </div>
        )}
      </For>
      <Show when={failure()}>
        {(failed) => (
          <div class="px-2 pt-2">
            <ErrorNotice message={`Couldn't delete ${failed().path}`} details={failed().details} />
          </div>
        )}
      </Show>
      <Show
        when={!loading() && !listError()}
        fallback={
          <Show when={listError()} fallback={<div class="grid min-h-0 flex-1 place-items-center"><Spinner label="Opening folder" class="text-ink-muted" /></div>}>
            {(error) => (
              <ErrorNotice
                class="m-2"
                message="Couldn't open this folder"
                details={error()}
                actions={<Button size="sm" variant="ghost" onClick={refresh}>Retry</Button>}
              />
            )}
          </Show>
        }
      >
        <Show
          when={matching().length > 0}
          fallback={
            <Show when={!filter()} fallback={<EmptyState icon="search" title="No matching files" />}>
              <EmptyState icon="folder" title={current().length > 0 ? "This folder is empty" : "No files yet"}>
                {current().length > 0
                  ? "Upload files here, or ask your agent to save something in this folder."
                  : "Files you upload or your agent creates show up here."}
              </EmptyState>
            </Show>
          }
        >
          <Show
            when={outputs().length > 0}
            fallback={
              <FileList
                label="Workspace files"
                entries={matching()}
                filter={filter()}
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
                <h2 class="px-4 pt-2 text-xs text-ink-subtle">This task's outputs</h2>
                <FileList
                  label="This task's outputs"
                  entries={outputs()}
                  filter={filter()}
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
                  <h2 class="px-4 pt-2 text-xs text-ink-subtle">Other workspace files</h2>
                  <FileList
                    label="Other workspace files"
                    entries={others()}
                    filter={filter()}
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
      </Show>
    </div>
  )
}

type TerminalPhase = "connecting" | "connected" | "lost"

function TerminalPane(props: { visible: boolean }) {
  const { terminal } = useLoftd()
  const [output, setOutput] = createSignal("")
  const [truncated, setTruncated] = createSignal(false)
  const [line, setLine] = createSignal("")
  const [phase, setPhase] = createSignal<TerminalPhase>("connecting")
  const [scroller, setScroller] = createSignal<HTMLPreElement>()
  let session: TerminalSession | undefined
  let generation = 0
  let retained = ""
  let container: HTMLDivElement | undefined
  let observer: ResizeObserver | undefined
  const fit = () => {
    if (!props.visible || !container || !session || container.clientWidth === 0 || container.clientHeight === 0) return
    const cols = Math.max(20, Math.floor(container.clientWidth / MONO_CHAR_WIDTH))
    const rows = Math.max(5, Math.floor(container.clientHeight / MONO_LINE_HEIGHT))
    session.resize(cols, rows)
  }
  const connect = () => {
    const token = ++generation
    session?.close()
    setPhase("connecting")
    let disconnected = false
    const lost = () => {
      disconnected = true
      if (token === generation) setPhase("lost")
    }
    try {
      session = terminal.open((text) => {
        if (token !== generation) return
        const next = retained + text
        if (next.length > MAX_TERMINAL_CHARS) setTruncated(true)
        retained = next.slice(-MAX_TERMINAL_CHARS)
        setOutput(retained)
      }, lost)
      void session.ready.then(() => {
        if (token !== generation || disconnected) return undefined
        setPhase("connected")
        fit()
        return undefined
      }, lost)
    } catch {
      session = undefined
      lost()
    }
  }
  useTrackedEffect(() => true, connect)
  const watch = (element: HTMLDivElement) => {
    container = element
    fit()
    observer?.disconnect()
    observer = new ResizeObserver(fit)
    observer.observe(element)
  }
  useSubscription(() => () => {
    generation += 1
    observer?.disconnect()
    session?.close()
  })
  useTrackedEffect(() => props.visible, fit)
  useStickToBottom(scroller, output)
  return (
    <div ref={(element) => watch(element)} class="mx-2 mb-2 flex min-h-0 flex-1 flex-col rounded-lg bg-sunken font-mono text-xs/5 text-ink">
      <Show when={phase() === "lost"}>
        <ErrorNotice
          class="m-2"
          message="Disconnected from the terminal."
          description="Reconnect to start a new terminal session. Your current input is kept."
          actions={<Button size="sm" variant="secondary" onClick={connect}>Reconnect</Button>}
        />
      </Show>
      <Show when={phase() === "connecting"}>
        <output class="flex items-center gap-2 px-3 pt-3 text-ink-muted"><Spinner /> Connecting to terminal…</output>
      </Show>
      <Show when={truncated()}>
        <p class="px-3 pt-2 text-ink-muted">Earlier terminal output is hidden.</p>
      </Show>
      <pre ref={setScroller} class="min-h-0 flex-1 overflow-y-auto px-3 pt-3 whitespace-pre-wrap">
        {output()}
      </pre>
      <form
        class="flex items-center gap-2 border-t border-line px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (phase() !== "connected" || !session) return
          if (session.write(`${line()}\r`) === false) setPhase("lost")
          else setLine("")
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
  open?: boolean
  tab: SideTab
  onTab: (tab: SideTab) => void
  onClose: () => void
  agent: string
  agentBusy: boolean
  highlightFile: string | null
  highlightAttempt?: number
  onOpenFile: (path: string) => void
  desktopWanted: boolean
  desktopAttempt: number
  desktopControl: DesktopControlPhase
  desktopWaking?: boolean
  desktopError?: string | null
  onTakeDesktop: () => void
  onHandBackDesktop: () => void
  onViewerControl: (phase: DesktopControlPhase) => void
  taskFiles?: readonly string[]
}) {
  const visible = (tab: SideTab) => props.open !== false && props.tab === tab
  const [shown, setShown] = createSignal<ReadonlySet<SideTab>>(new Set(untrack(() => props.open === false ? [] : [props.tab])))
  useTrackedEffect(() => props.open === false ? null : props.tab, (tab) => {
    if (tab !== null) setShown((current) => current.has(tab) ? current : new Set([...current, tab]))
  })
  return (
    <PaneTabs
      label="Workspace"
      class="min-h-0 flex-1"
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
            <Show when={shown().has("desktop")}>
              <DesktopPane
                agent={props.agent}
                agentBusy={props.agentBusy}
                wanted={props.desktopWanted}
                attempt={props.desktopAttempt}
                control={props.desktopControl}
                waking={props.desktopWaking}
                error={props.desktopError}
                onTake={props.onTakeDesktop}
                onHandBack={props.onHandBackDesktop}
                onViewerControl={props.onViewerControl}
              />
            </Show>
          ),
        },
        {
          value: "files", label: "Files", icon: "folder", keepMounted: true,
          panel: () => (
            <Show when={shown().has("files")}>
              <FilesPane visible={visible("files")} highlight={props.highlightFile} highlightAttempt={props.highlightAttempt} onOpen={props.onOpenFile} taskFiles={props.taskFiles} />
            </Show>
          ),
        },
        {
          value: "terminal", label: "Terminal", icon: "terminal", keepMounted: true,
          panel: () => <Show when={shown().has("terminal")}><TerminalPane visible={visible("terminal")} /></Show>,
        },
      ]}
    />
  )
}
