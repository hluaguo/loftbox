import { requestJson, requestText, type ApiOptions } from "./http.ts"
import type { FilesApi, WorkspaceEntry } from "./protocol.ts"

const DEFAULT_ENTRY_LIMIT = 400
const DEFAULT_MAX_DEPTH = 5
const DEFAULT_POLL_MS = 5000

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

function fingerprintOf(entries: readonly WorkspaceEntry[]): string {
  return entries.map((entry) => `${entry.path}\u0000${entry.kind}\u0000${entry.size}\u0000${entry.modified}`).join("\n")
}

export function createFilesApi(options?: FilesApiOptions): FilesApi {
  const entryLimit = options?.entryLimit ?? DEFAULT_ENTRY_LIMIT
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH
  const pollMs = options?.pollMs ?? DEFAULT_POLL_MS
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  let refreshing = false
  let watched = ""
  let seen: string | null = null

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
    watched = path
    const listing = await readDirectory(path)
    return byDirectory(listing.map((item) => entryOf(joinPath(path, item.name), item)))
  }

  const notify = () => {
    for (const listener of listeners) listener()
  }

  const refresh = async () => {
    if (refreshing) return
    refreshing = true
    try {
      const next = fingerprintOf(await listDir(watched))
      if (seen !== null && next !== seen) notify()
      seen = next
    } catch (error) {
      void error
    } finally {
      refreshing = false
    }
  }

  const onFocus = () => {
    void refresh()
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
    timer = setInterval(() => {
      void refresh()
    }, pollMs)
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus)
  }

  return {
    list,
    listDir,
    subscribe(listener) {
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) stop()
      }
    },
    downloadUrl(path) {
      return filesUrl(path)
    },
    read(path) {
      return requestText(filesUrl(path), {}, options)
    },
    async put(path, content) {
      await requestText(filesUrl(path), { method: "PUT", body: content }, options)
      notify()
    },
    async remove(path) {
      await requestText(filesUrl(path), { method: "DELETE" }, options)
      notify()
    },
  }
}
