import type { WorkspaceEntry } from "@loftbox/shared/api"

export type StubFile = WorkspaceEntry & { readonly content: string }

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

export function createStubWorkspaceFs() {
  const files = new Map<string, StubFile>()
  const listeners = new Set<() => void>()
  const put = (path: string, content: string, modified = new Date().toISOString()) => {
    files.set(path, { path, kind: "file", size: new TextEncoder().encode(content).length, modified, content })
    for (const listener of listeners) listener()
  }
  put("sales-q3.csv", "region,month,revenue\nNorth,Jul,182000\nNorth,Aug,190500\nSouth,Jul,121000\nSouth,Aug,133800\n", minutesAgo(60 * 26))
  put("notes/kickoff-2026-11-20.md", "# Kickoff\n\n- Owners: Dana, Ravi\n- Ship pricing page by Dec 12\n", minutesAgo(60 * 50))
  put("competitors.txt", "Northwind\nContoso\nFabrikam\n", minutesAgo(60 * 49))
  put("q3-sales-summary.md", "# Q3 sales summary\n\nRevenue grew 6.4% quarter over quarter, led by the South region.\n", minutesAgo(60 * 25))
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
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type StubWorkspaceFs = ReturnType<typeof createStubWorkspaceFs>
