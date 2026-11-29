import { useSubscription, useTimeout } from "@loftbox/shared/effects"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { LiveStatus } from "@loftbox/shared/ui/status"
import { useClipboard } from "@loftbox/shared/ui/clipboard"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { Segmented } from "@loftbox/shared/ui/segmented"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { fileFormat, fileName } from "./format.ts"
import { RichText } from "./rich-text.tsx"

export type PreviewKind = "markdown" | "table" | "image" | "page" | "pdf" | "text" | "none"

export type CiteSelection = { readonly path: string; readonly excerpt: string }

type FrameState = "loading" | "ready" | "unavailable"
type MarkdownView = "rendered" | "source"

type PendingCite = { readonly left: number; readonly top: number; readonly excerpt: string }

const TEXT = new Set(["txt", "json", "log", "yaml", "yml", "xml", "ts", "js", "py", "sh"])
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"])
const EXCERPT_LIMIT = 400

export function previewKind(path: string): PreviewKind {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? ""
  if (ext === "md" || ext === "markdown") return "markdown"
  if (ext === "csv" || ext === "tsv") return "table"
  if (ext === "html" || ext === "htm") return "page"
  if (ext === "pdf") return "pdf"
  if (IMAGE.has(ext)) return "image"
  if (TEXT.has(ext)) return "text"
  return "none"
}

export function parseTable(source: string, separator = ","): string[][] {
  const rows: string[][] = []
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue
    const cells: string[] = []
    let cell = ""
    let quoted = false
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i]
      if (quoted && char === '"' && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (char === '"') quoted = !quoted
      else if (char === separator && !quoted) {
        cells.push(cell)
        cell = ""
      } else cell += char
    }
    cells.push(cell)
    rows.push(cells)
  }
  return rows
}

function excerptOf(source: string): string {
  const text = source.replace(/\s+/g, " ").trim()
  return text.length > EXCERPT_LIMIT ? `${text.slice(0, EXCERPT_LIMIT)}…` : text
}

function Table(props: {
  source: string
  separator: string
  setBody: (element: HTMLDivElement) => void
  onSelect: () => void
  onScroll: () => void
}) {
  const rows = () => parseTable(props.source, props.separator)
  return (
    <div
      ref={props.setBody}
      role="presentation"
      onMouseUp={() => props.onSelect()}
      onScroll={() => props.onScroll()}
      class="min-h-0 flex-1 overflow-auto p-4"
    >
      <table class="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <For each={rows()[0] ?? []}>{(cell) => <th class="border-b border-edge px-3 py-2 text-start font-medium text-ink">{cell}</th>}</For>
          </tr>
        </thead>
        <tbody>
          <For each={rows().slice(1)}>
            {(row) => (
              <tr class="border-b border-line">
                <For each={row}>{(cell) => <td class="px-3 py-2 text-ink-muted tabular-nums">{cell}</td>}</For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  )
}

type PreviewProps = {
  readonly path: string
  readonly onShowInFiles: () => void
  readonly onAskToRevise?: (path: string) => void
  readonly onCite?: (cite: CiteSelection) => void
}

function PreviewPanel(props: PreviewProps) {
  const clipboard = useClipboard()
  const { files } = useLoftd()
  const [text, setText] = createSignal<string | null>(null)
  const [failed, setFailed] = createSignal(false)
  const [frame, setFrame] = createSignal<FrameState>("loading")
  const [view, setView] = createSignal<MarkdownView>("rendered")
  const [fullscreen, setFullscreen] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [copyFailed, setCopyFailed] = createSignal(false)
  const [copyNote, setCopyNote] = createSignal("")
  const [body, setBody] = createSignal<HTMLElement>()
  const [citeAt, setCiteAt] = createSignal<PendingCite | null>(null)
  const later = useTimeout()
  const kind = () => previewKind(props.path)
  const format = () => fileFormat(props.path)
  const readable = () => kind() === "markdown" || kind() === "table" || kind() === "text"
  const previewable = () => kind() === "page" || kind() === "image" || kind() === "pdf" || kind() === "markdown"
  const name = () => fileName(props.path)

  const load = () => {
    if (!readable()) return
    files.read(props.path).then(
      (source) => {
        setText(source)
        setFailed(false)
        return source
      },
      () => {
        setFailed(true)
        return undefined
      },
    )
  }

  useSubscription(() => {
    load()
    return files.subscribe(load)
  })

  const copy = () => {
    clipboard.writeText(text() ?? "").then(
      () => {
        setCopyFailed(false)
        setCopied(true)
        setCopyNote("Copied.")
        later(() => setCopied(false), 1500)
        return undefined
      },
      () => {
        setCopied(false)
        setCopyFailed(true)
        setCopyNote("Couldn't copy.")
        return undefined
      },
    )
  }

  const hideCite = () => setCiteAt(null)

  const readSelection = () => {
    const container = body()
    const selection = window.getSelection()
    if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      hideCite()
      return
    }
    const excerpt = excerptOf(selection.toString())
    if (!excerpt || !container.contains(selection.anchorNode)) {
      hideCite()
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    setCiteAt({ left: rect.left + rect.width / 2, top: rect.top, excerpt })
  }

  const cite = () => {
    const pending = citeAt()
    if (!pending) return
    props.onCite?.({ path: props.path, excerpt: pending.excerpt })
    window.getSelection()?.removeAllRanges()
    hideCite()
  }

  const loadHandlers = { onLoad: () => setFrame("ready"), onError: () => setFrame("unavailable") }

  return (
    <div
      role="presentation"
      class={cls("flex min-h-0 flex-1 flex-col", fullscreen() && "fixed inset-0 z-40 bg-surface")}
      tabindex={-1}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Escape" && fullscreen()) setFullscreen(false)
      }}
    >
      <div class="flex h-10 shrink-0 items-center gap-1 border-b border-line ps-4 pe-2">
        <span class="min-w-0 flex-1 truncate text-xs text-ink-subtle" title={props.path}>
          Your files / {props.path}
        </span>
        <Show when={props.onAskToRevise}>
          <Button size="xs" variant="secondary" icon="pencil" onClick={() => props.onAskToRevise?.(props.path)}>
            Ask to revise
          </Button>
        </Show>
        <Show when={kind() === "markdown"}>
          <Segmented
            label="Markdown view"
            density="xs"
            items={[
              { value: "rendered", label: "Rendered" },
              { value: "source", label: "Source" },
            ]}
            value={view()}
            onValueChange={(value) => setView(value === "source" ? "source" : "rendered")}
          />
        </Show>
        <Show when={readable()}>
          <IconButton
            size="sm"
            icon={copied() ? "check" : copyFailed() ? "alert" : "copy"}
            label={copied() ? "Copied" : copyFailed() ? "Couldn't copy" : "Copy"}
            class={copied() ? "ui-icon-pop" : undefined}
            onClick={copy}
          />
        </Show>
        <LiveStatus message={copyNote()} />
        <Show when={previewable()}>
          <IconButton
            size="sm"
            icon={fullscreen() ? "compress" : "expand"}
            label={fullscreen() ? "Exit full screen" : "Full screen"}
            onClick={() => setFullscreen((open) => !open)}
          />
        </Show>
        <IconButton size="sm" icon="folder" label="Show in files" onClick={() => props.onShowInFiles()} />
        <a
          href={files.downloadUrl(props.path)}
          download={name()}
          aria-label="Download"
          title="Download"
          class="ui-button-frame ui-btn-ghost inline-flex size-7 items-center justify-center rounded-lg select-none"
        >
          <Icon name="download" />
        </a>
      </div>
      <Switch>
        <Match when={failed()}>
          <ErrorNotice class="m-4" message="Couldn't open this file" description="Download it instead, or ask the agent to save it again." />
        </Match>
        <Match when={kind() === "none"}>
          <EmptyState icon="file" title={`${format().kind} files can't be previewed here`}>
            Download it to open it on your computer.
          </EmptyState>
        </Match>
        <Match when={kind() === "image"}>
          <Show
            when={frame() === "unavailable"}
            fallback={
              <div class="relative grid min-h-0 flex-1 place-items-center overflow-auto bg-sunken p-4">
                <Show when={frame() === "loading"}>
                  <Spinner class="absolute text-ink-subtle" label={`Opening ${name()}`} />
                </Show>
                <img
                  src={files.downloadUrl(props.path)}
                  alt={name()}
                  {...loadHandlers}
                  class={cls("max-h-full max-w-full object-contain", frame() !== "ready" && "invisible")}
                />
              </div>
            }
          >
            <ErrorNotice class="m-4" message="Couldn't open this file" description="Download it instead, or ask the agent to save it again." />
          </Show>
        </Match>
        <Match when={kind() === "pdf" || kind() === "page"}>
          <Show
            when={frame() === "unavailable"}
            fallback={
              <div class="relative flex min-h-0 flex-1 flex-col">
                <Show when={frame() === "loading"}>
                  <div class="absolute inset-0 grid place-items-center">
                    <Spinner class="text-ink-subtle" label={`Opening ${name()}`} />
                  </div>
                </Show>
                <iframe
                  title={`Preview of ${name()}`}
                  sandbox={kind() === "page" ? "allow-scripts" : undefined}
                  src={files.downloadUrl(props.path)}
                  {...loadHandlers}
                  class={cls("min-h-0 flex-1 border-0", kind() === "page" ? "bg-surface" : "bg-sunken", frame() !== "ready" && "invisible")}
                />
              </div>
            }
          >
            <ErrorNotice class="m-4" message="Couldn't open this file" description="Download it instead, or ask the agent to save it again." />
          </Show>
        </Match>
        <Match when={text() === null}>
          <div class="grid flex-1 place-items-center">
            <Spinner class="text-ink-subtle" label="Opening file" />
          </div>
        </Match>
        <Match when={kind() === "table"}>
          <Table
            source={text() ?? ""}
            separator={props.path.toLowerCase().endsWith(".tsv") ? "\t" : ","}
            setBody={setBody}
            onSelect={readSelection}
            onScroll={hideCite}
          />
        </Match>
        <Match when={kind() === "markdown"}>
          <div
            ref={setBody}
            role="presentation"
            onMouseUp={() => readSelection()}
            onScroll={() => hideCite()}
            class="min-h-0 flex-1 overflow-y-auto px-6 py-8 text-sm/6 text-ink"
          >
            <div class="mx-auto max-w-3xl">
              <Show when={view() === "source"} fallback={<RichText source={text() ?? ""} />}>
                <pre class="font-mono text-xs/5 whitespace-pre-wrap">{text()}</pre>
              </Show>
            </div>
          </div>
        </Match>
        <Match when={kind() === "text"}>
          <div
            ref={setBody}
            role="presentation"
            onMouseUp={() => readSelection()}
            onScroll={() => hideCite()}
            class="min-h-0 flex-1 overflow-auto px-4 py-3"
          >
            <pre class="font-mono text-xs/5 whitespace-pre-wrap text-ink">{text()}</pre>
          </div>
        </Match>
      </Switch>
      <Show when={kind() === "page" && frame() !== "unavailable"}>
        <p class="border-t border-line px-3 py-1 text-xs text-ink-subtle">Shown in a sandbox: the page can't reach your workspace or sign-ins.</p>
      </Show>
      <Show when={citeAt()}>
        {(at) => (
          <div
            role="presentation"
            class="fixed z-50 -translate-x-1/2 -translate-y-full pb-1"
            style={{ left: `${at().left}px`, top: `${at().top}px` }}
            onMouseDown={(event: MouseEvent) => event.preventDefault()}
          >
            <Button size="sm" variant="secondary" icon="clipboard" aria-label="Cite in composer" onClick={cite}>
              Cite in composer
            </Button>
          </div>
        )}
      </Show>
    </div>
  )
}

export function FilePreview(props: PreviewProps) {
  return (
    <Show when={props.path} keyed>
      {(path) => (
        <PreviewPanel path={path} onShowInFiles={props.onShowInFiles} onAskToRevise={props.onAskToRevise} onCite={props.onCite} />
      )}
    </Show>
  )
}
