import { request, requestJson, requestText, revalidateJson, type ApiOptions, type JsonSnapshot } from "./http.ts"
import type { FilesApi, WorkspaceEntry } from "./protocol.ts"

const DEFAULT_ENTRY_LIMIT = 400
const DEFAULT_MAX_DEPTH = 5
const DEFAULT_POLL_MS = 5000
const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

type ServerEntry = {
  readonly name: string
  readonly dir: boolean
  readonly size: number
  readonly mtime: string
}

export type FilesApiOptions = ApiOptions & {
  readonly entryLimit?: number
  readonly maxDepth?: number
  readonly pollMs?: number
}

function segmentsOf(path: string): string[] {
  const segments = path.split("/").filter((segment) => segment.length > 0)
  for (const segment of segments) {
    if (segment === "." || segment === "..") throw new Error(`${JSON.stringify(path)} leaves the workspace`)
  }
  return segments
}

export function filesUrl(path: string): string {
  const segments = segmentsOf(path)
  if (segments.length === 0) return "/files/"
  return `/files/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`
}

function previewUrl(path: string, revision: number): string {
  const segments = segmentsOf(path)
  if (segments.length === 0) throw new Error("A directory cannot be previewed")
  return `/preview/${segments.map((segment) => encodeURIComponent(segment)).join("/")}?revision=${revision}`
}

function joinPath(directory: string, name: string): string {
  return directory.length === 0 ? name : `${directory}/${name}`
}

function entryOf(path: string, item: ServerEntry): WorkspaceEntry {
  const parsed = Date.parse(item.mtime)
  return {
    path,
    kind: item.dir ? "dir" : "file",
    size: item.size,
    modified: new Date(Number.isNaN(parsed) ? 0 : parsed).toISOString(),
  }
}

function byDirectory(entries: readonly WorkspaceEntry[]): readonly WorkspaceEntry[] {
  return entries.toSorted((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
    return a.path.localeCompare(b.path)
  })
}

function sameListing(before: readonly ServerEntry[], after: readonly ServerEntry[]): boolean {
  if (before.length !== after.length) return false
  const byName = new Map(before.map((entry) => [entry.name, entry]))
  return after.every((entry) => {
    const old = byName.get(entry.name)
    return old !== undefined && old.dir === entry.dir && old.size === entry.size && old.mtime === entry.mtime
  })
}

type DirectorySnapshot = JsonSnapshot<readonly ServerEntry[]>

type Watch = {
  readonly listeners: Set<() => void>
  seen?: DirectorySnapshot
  delivering?: DirectorySnapshot
  refreshing: boolean
  failed: boolean
}

export function createFilesApi(options?: FilesApiOptions): FilesApi {
  const entryLimit = options?.entryLimit ?? DEFAULT_ENTRY_LIMIT
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH
  const pollMs = options?.pollMs ?? DEFAULT_POLL_MS
  const watchers = new Map<string, Watch>()
  let timer: ReturnType<typeof setInterval> | undefined

  const readDirectory = (path: string) => requestJson<readonly ServerEntry[]>(filesUrl(path), {}, options)

  const nested = async (path: string): Promise<readonly ServerEntry[] | null> => {
    try {
      return await readDirectory(path)
    } catch (error) {
      void error
      return null
    }
  }

  const list = async (): Promise<readonly WorkspaceEntry[]> => {
    const entries: WorkspaceEntry[] = []
    const pending: { readonly path: string; readonly depth: number }[] = [{ path: "", depth: 0 }]
    for (let index = 0; index < pending.length && entries.length < entryLimit; index += 1) {
      const dir = pending[index]
      if (!dir) break
      const listing = dir.path === "" ? await readDirectory("") : await nested(dir.path)
      if (listing === null) continue
      for (const item of listing) {
        if (entries.length >= entryLimit) break
        const path = joinPath(dir.path, item.name)
        entries.push(entryOf(path, item))
        if (item.dir && dir.depth + 1 < maxDepth) pending.push({ path, depth: dir.depth + 1 })
      }
    }
    return entries.toSorted((a, b) => b.modified.localeCompare(a.modified) || a.path.localeCompare(b.path))
  }

  const listDir = async (path: string): Promise<readonly WorkspaceEntry[]> => {
    const directory = segmentsOf(path).join("/")
    const watch = watchers.get(directory)
    const listing = watch?.delivering ?? await revalidateJson<readonly ServerEntry[]>(filesUrl(directory), undefined, options)
    if (watch && watchers.get(directory) === watch && !watch.seen && !watch.failed) watch.seen = listing
    return byDirectory(listing.value.map((item) => entryOf(joinPath(directory, item.name), item)))
  }

  const notify = (watch: Watch, listing?: DirectorySnapshot) => {
    // A folder pane reading in response to this poll can use the bytes we just received.
    watch.delivering = listing
    try {
      for (const listener of Array.from(watch.listeners)) listener()
    } finally {
      watch.delivering = undefined
    }
  }

  const notifyAll = () => {
    const active = Array.from(watchers.values())
    for (const watch of active) notify(watch)
  }

  const refresh = async (directory: string, watch: Watch) => {
    if (watch.refreshing) return
    watch.refreshing = true
    try {
      const next = await revalidateJson(filesUrl(directory), watch.seen, options)
      if (watchers.get(directory) !== watch) return
      const changed = watch.failed || !watch.seen || (next !== watch.seen && !sameListing(watch.seen.value, next.value))
      watch.seen = next
      watch.failed = false
      if (changed) notify(watch, next)
    } catch (error) {
      void error
      if (watchers.get(directory) !== watch || watch.failed) return
      watch.failed = true
      notify(watch)
    } finally {
      watch.refreshing = false
    }
  }

  const onFocus = () => {
    for (const [directory, watch] of watchers) void refresh(directory, watch)
  }

  const stop = () => {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    if (typeof window !== "undefined") window.removeEventListener("focus", onFocus)
  }

  const start = () => {
    if (timer !== undefined) return
    timer = setInterval(onFocus, pollMs)
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus)
  }

  return {
    list,
    listDir,
    subscribe(listener, directory = "") {
      const path = segmentsOf(directory).join("/")
      let watch = watchers.get(path)
      if (!watch) {
        watch = { listeners: new Set(), refreshing: false, failed: false }
        watchers.set(path, watch)
      }
      const current = watch
      current.listeners.add(listener)
      start()
      return () => {
        current.listeners.delete(listener)
        if (current.listeners.size === 0 && watchers.get(path) === current) watchers.delete(path)
        if (watchers.size === 0) stop()
      }
    },
    downloadUrl(path) {
      return filesUrl(path)
    },
    async preview(path, revision) {
      const url = previewUrl(path, revision)
      await request(url, { method: "HEAD" }, options)
      return url
    },
    read(path) {
      return requestText(filesUrl(path), { maxBytes: MAX_TEXT_PREVIEW_BYTES }, options)
    },
    async put(path, content, overwrite = false) {
      await requestText(filesUrl(path), { method: "PUT", body: content, headers: overwrite ? undefined : { "If-None-Match": "*" } }, options)
      notifyAll()
    },
    async remove(path) {
      await requestText(filesUrl(path), { method: "DELETE" }, options)
      notifyAll()
    },
  }
}
