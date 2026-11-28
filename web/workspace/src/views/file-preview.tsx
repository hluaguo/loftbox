import { useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { fileFormat, fileName } from "./format.ts"
import { RichText } from "./rich-text.tsx"

export type PreviewKind = "markdown" | "table" | "image" | "page" | "pdf" | "text" | "none"

const TEXT = new Set(["txt", "json", "log", "yaml", "yml", "xml", "ts", "js", "py", "sh"])
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"])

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

function Table(props: { source: string; separator: string }) {
  const rows = () => parseTable(props.source, props.separator)
  return (
    <div class="min-h-0 flex-1 overflow-auto p-4">
      <table class="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <For each={rows()[0] ?? []}>{(cell) => <th class="border-b border-line-strong px-3 py-2 text-start font-medium text-ink">{cell}</th>}</For>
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

export function FilePreview(props: { path: string; onShowInFiles: () => void }) {
  const { files } = useLoftd()
  const [text, setText] = createSignal<string | null>(null)
  const [failed, setFailed] = createSignal(false)
  const kind = () => previewKind(props.path)
  const load = () => {
    const path = props.path
    if (kind() !== "markdown" && kind() !== "table" && kind() !== "text") return
    files
      .read(path)
      .then((body) => {
        if (path === props.path) setText(body)
        return body
      })
      .catch(() => setFailed(true))
  }
  useSubscription(() => {
    load()
    return files.subscribe(load)
  })
  const format = () => fileFormat(props.path)
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <span class="min-w-0 flex-1 truncate text-xs text-ink-subtle" title={props.path}>
          Your files / {props.path}
        </span>
        <Button size="xs" variant="ghost" icon="folder" onClick={() => props.onShowInFiles()}>
          Show in files
        </Button>
        <a
          href={files.downloadUrl(props.path)}
          download={fileName(props.path)}
          class="ui-button-frame ui-btn-secondary inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs select-none"
        >
          <Icon name="download" class="size-3.5" />
          Download
        </a>
      </div>
      <Switch>
        <Match when={failed()}>
          <EmptyState icon="alert" title="Couldn't open this file">
            Download it instead, or ask the agent to save it again.
          </EmptyState>
        </Match>
        <Match when={kind() === "none"}>
          <EmptyState icon="file" title={`${format().kind} files can't be previewed here`}>
            Download it to open it on your computer.
          </EmptyState>
        </Match>
        <Match when={kind() === "image"}>
          <div class="grid min-h-0 flex-1 place-items-center overflow-auto bg-sunken p-4">
            <img src={files.downloadUrl(props.path)} alt={fileName(props.path)} class="max-h-full max-w-full object-contain" />
          </div>
        </Match>
        <Match when={kind() === "pdf"}>
          <iframe title={`Preview of ${fileName(props.path)}`} src={files.downloadUrl(props.path)} class="min-h-0 flex-1 border-0 bg-sunken" />
        </Match>
        <Match when={kind() === "page"}>
          <iframe
            title={`Preview of ${fileName(props.path)}`}
            sandbox="allow-scripts"
            src={files.downloadUrl(props.path)}
            class="min-h-0 flex-1 border-0 bg-surface"
          />
        </Match>
        <Match when={text() === null}>
          <div class="grid flex-1 place-items-center">
            <Spinner class="text-ink-subtle" label="Opening file" />
          </div>
        </Match>
        <Match when={kind() === "table"}>
          <Table source={text() ?? ""} separator={props.path.toLowerCase().endsWith(".tsv") ? "\t" : ","} />
        </Match>
        <Match when={kind() === "markdown"}>
          <div class="min-h-0 flex-1 overflow-y-auto px-6 py-8 text-sm/6 text-ink">
            <div class="mx-auto max-w-3xl">
              <RichText source={text() ?? ""} />
            </div>
          </div>
        </Match>
        <Match when={kind() === "text"}>
          <pre class="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-xs/5 whitespace-pre-wrap text-ink">{text()}</pre>
        </Match>
      </Switch>
      <Show when={kind() === "page"}>
        <p class="border-t border-line px-3 py-1.5 text-xs text-ink-subtle">Shown in a sandbox: the page can't reach your workspace or sign-ins.</p>
      </Show>
    </div>
  )
}
