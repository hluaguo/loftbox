import type { WorkspaceEntry } from "@loftbox/shared/api"

export type MemoryFile = WorkspaceEntry & { readonly content: string }

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

function byDirectory(entries: readonly WorkspaceEntry[]): readonly WorkspaceEntry[] {
  return entries.toSorted((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
    return a.path.localeCompare(b.path)
  })
}

export function createMemoryFs() {
  const files = new Map<string, MemoryFile>()
  const listeners = new Set<() => void>()
  const put = (path: string, content: string, modified = new Date().toISOString()) => {
    files.set(path, { path, kind: "file", size: new TextEncoder().encode(content).length, modified, content })
    for (const listener of listeners) listener()
  }
  put("sales-q3.csv", "region,month,revenue\nNorth,Jul,182000\nNorth,Aug,190500\nSouth,Jul,121000\nSouth,Aug,133800\n", minutesAgo(60 * 26))
  put("notes/kickoff-2026-11-20.md", "# Kickoff\n\n- Owners: Dana, Ravi\n- Ship pricing page by Dec 12\n", minutesAgo(60 * 50))
  put("competitors.txt", "Northwind\nContoso\nFabrikam\n", minutesAgo(60 * 49))
  put("q3-sales-summary.md", "# Q3 sales summary\n\nRevenue grew 6.4% quarter over quarter, led by the South region.\n", minutesAgo(60 * 25))
  const under = (directory: string) => {
    const prefix = directory.length === 0 ? "" : `${directory}/`
    return [...files.values()].filter((file) => file.path.startsWith(prefix))
  }
  return {
    put,
    remove(path: string) {
      if (files.delete(path)) {
        for (const listener of listeners) listener()
      }
    },
    get: (path: string) => files.get(path),
    list: (): readonly WorkspaceEntry[] =>
      [...files.values()]
        .map(({ path, kind, size, modified }) => ({ path, kind, size, modified }))
        .toSorted((a, b) => b.modified.localeCompare(a.modified)),
    listDir: (path: string): readonly WorkspaceEntry[] => {
      const prefix = path.length === 0 ? "" : `${path}/`
      const directories = new Map<string, string>()
      const entries: WorkspaceEntry[] = []
      for (const file of under(path)) {
        const rest = file.path.slice(prefix.length)
        const slash = rest.indexOf("/")
        if (slash < 0) {
          entries.push({ path: file.path, kind: "file", size: file.size, modified: file.modified })
          continue
        }
        const directory = `${prefix}${rest.slice(0, slash)}`
        const newest = under(directory).map((entry) => entry.modified).toSorted().at(-1)
        directories.set(directory, newest ?? file.modified)
      }
      for (const [directory, modified] of directories) entries.push({ path: directory, kind: "dir", size: 0, modified })
      return byDirectory(entries)
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type MemoryFs = ReturnType<typeof createMemoryFs>
