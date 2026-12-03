import type { FetchLike, Loftd } from "@loftbox/shared/api"
import { createFilesApi } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { SidePane } from "../src/views/side-pane.tsx"

type Call = { readonly url: string; readonly method: string; readonly body: BodyInit | null | undefined }

type Recorder = FetchLike & { readonly calls: readonly Call[] }

function recorder(handler: (call: Call) => Response): Recorder {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", body: init?.body }
    calls.push(call)
    return handler(call)
  }
  return Object.assign(fetch, { calls })
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

type ServerEntry = {
  readonly name: string
  readonly dir: boolean
  readonly size: number
  readonly mtime: string
}

function entry(name: string, dir: boolean, mtime: string): ServerEntry {
  return { name, dir, size: dir ? 0 : 6, mtime }
}

function workspaceServer(): Recorder {
  const tree = new Map<string, ServerEntry[]>([
    [
      "",
      [entry("report.md", false, "2026-01-03T00:00:00Z"), entry("notes", true, "2026-01-02T00:00:00Z")],
    ],
    [
      "notes",
      [entry("drafts", true, "2026-01-01T00:00:00Z"), entry("plan.md", false, "2026-01-01T00:00:00Z")],
    ],
    ["notes/drafts", []],
  ])
  return recorder((call) => {
    if (call.method === "PUT") {
      const directory = call.url.slice("/files/".length).split("/").slice(0, -1).join("/")
      const name = call.url.split("/").at(-1) ?? "upload.txt"
      const listing = tree.get(directory) ?? []
      tree.set(directory, [...listing, entry(name, false, "2026-01-04T00:00:00Z")])
      return json(201, { name, size: 6, mtime: "2026-01-04T00:00:00Z" })
    }
    const path = call.url === "/files/" ? "" : decodeURIComponent(call.url.slice("/files/".length))
    return json(200, tree.get(path) ?? [])
  })
}

function liveFiles(fetch: FetchLike): Loftd {
  return { ...createTestLoftd({ delayScale: 0 }), files: createFilesApi({ fetch, pollMs: 60_000 }) }
}

function renderFiles(loftd: Loftd, highlightFile: string | null = null) {
  return render(() => (
    <LoftdContext value={loftd}>
      <SidePane
        tab="files"
        onTab={() => undefined}
        onClose={() => undefined}
        agent="Loft"
        agentBusy={false}
        highlightFile={highlightFile}
        onOpenFile={() => undefined}
        desktopWanted={false}
        desktopAttempt={0}
        desktopControl="watching"
        onTakeDesktop={() => undefined}
        onHandBackDesktop={() => undefined}
        onViewerControl={() => undefined}
      />
    </LoftdContext>
  ))
}

test("opening a folder lists only that directory and the breadcrumb returns to the root", async () => {
  const fetch = workspaceServer()
  renderFiles(liveFiles(fetch))

  expect(await screen.findByRole("button", { name: "Open notes" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Open notes/plan.md" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Open notes" }))
  expect(fetch.calls.map((call) => call.url)).toContain("/files/notes")

  expect(await screen.findByRole("button", { name: "Open notes/plan.md" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Open notes/drafts" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Open report.md" })).toBeNull()
  expect(fetch.calls.map((call) => call.url)).toContain("/files/notes")
  expect(screen.getByRole("button", { name: "notes" }).getAttribute("aria-current")).toBe("page")

  fireEvent.click(screen.getByRole("button", { name: "Your files" }))

  expect(await screen.findByRole("button", { name: "Open report.md" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Open notes/plan.md" })).toBeNull()
  expect(screen.getByRole("button", { name: "Your files" }).getAttribute("aria-current")).toBe("page")
})

test("a middle breadcrumb jumps back to that folder", async () => {
  const fetch = workspaceServer()
  renderFiles(liveFiles(fetch))

  fireEvent.click(await screen.findByRole("button", { name: "Open notes" }))
  fireEvent.click(await screen.findByRole("button", { name: "Open notes/drafts" }))
  expect(await screen.findByText("This folder is empty")).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "notes" }))

  expect(await screen.findByRole("button", { name: "Open notes/plan.md" })).toBeTruthy()
  expect(fetch.calls.map((call) => call.url)).toContain("/files/notes")
})

test("uploads land in the folder being viewed", async () => {
  const fetch = workspaceServer()
  const { container } = renderFiles(liveFiles(fetch))

  fireEvent.click(await screen.findByRole("button", { name: "Open notes" }))
  await screen.findByRole("button", { name: "Open notes/plan.md" })
  const input = container.querySelector('input[type="file"]')
  expect(input).toBeInstanceOf(HTMLInputElement)
  fireEvent.change(input as HTMLInputElement, { target: { files: [new File(["hello"], "upload.txt", { type: "text/plain" })] } })

  await waitFor(() => expect(fetch.calls.map((call) => `${call.method} ${call.url}`)).toContain("PUT /files/notes/upload.txt"))
  expect(await screen.findByRole("button", { name: "Open notes/upload.txt" })).toBeTruthy()
})

test("Show in files opens the folder that holds the highlighted file", async () => {
  const fetch = workspaceServer()
  renderFiles(liveFiles(fetch), "notes/plan.md")

  expect(await screen.findByRole("button", { name: "Open notes/plan.md" })).toBeTruthy()
  expect(fetch.calls.map((call) => call.url)).toContain("/files/notes")
  expect(screen.getByRole("button", { name: "notes" }).getAttribute("aria-current")).toBe("page")
})

test("an empty folder says so and keeps the way back", async () => {
  const fetch = workspaceServer()
  renderFiles(liveFiles(fetch))

  fireEvent.click(await screen.findByRole("button", { name: "Open notes" }))
  fireEvent.click(await screen.findByRole("button", { name: "Open notes/drafts" }))

  expect(await screen.findByText("This folder is empty")).toBeTruthy()
  expect(fetch.calls.map((call) => call.url)).toContain("/files/notes/drafts")
  expect(screen.getByRole("button", { name: "Your files" })).toBeTruthy()
})

test("file refresh preserves the focused row when another file arrives", async () => {
  const loftd = createTestLoftd()
  renderFiles(loftd)
  const file = await screen.findByRole("button", { name: "Open sales-q3.csv" })
  file.focus()
  await loftd.files.put("other-report.txt", "A synthetic report")
  await screen.findByRole("button", { name: "Open other-report.txt" })
  expect(screen.getByRole("button", { name: "Open sales-q3.csv" })).toBe(file)
  expect(document.activeElement).toBe(file)
})

test("a large folder reveals the next rows in order and searches all filenames", async () => {
  const rows = Array.from({ length: 105 }, (_, i) => entry(`note-${String(i).padStart(3, "0")}.md`, false, "2026-01-03T00:00:00Z"))
  const fetch = recorder(() => json(200, rows))
  renderFiles(liveFiles(fetch), "note-104.md")
  await screen.findByRole("button", { name: "Open note-104.md" })
  expect(screen.queryByRole("button", { name: "Open note-040.md" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: /Show more files/ }))
  const next = await screen.findByRole("button", { name: "Open note-040.md" })
  await waitFor(() => expect(document.activeElement).toBe(next))
  const filter = screen.getByRole("textbox", { name: "Filter files in this folder" })
  fireEvent.input(filter, { target: { value: "TE-097" } })
  await screen.findByRole("link", { name: "Download note-097.md" })
  expect(screen.queryByRole("button", { name: "Open note-104.md" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Delete note-097.md" }))
  expect(await screen.findByRole("button", { name: "Confirm delete note-097.md" })).toBeTruthy()
  fireEvent.input(filter, { target: { value: "missing" } })
  expect(await screen.findByRole("heading", { name: "No matching files" })).toBeTruthy()
  fireEvent.input(filter, { target: { value: "" } })
  await screen.findByRole("button", { name: "Open note-104.md" })
  expect(screen.queryByRole("button", { name: "Open note-040.md" })).toBeNull()
})

test("the folder chevron is inside the primary row button", async () => {
  const loftd = createTestLoftd()
  renderFiles(loftd)
  const folder = await screen.findByRole("button", { name: "Open notes" })
  expect(folder.querySelectorAll("svg")).toHaveLength(2)
  expect(folder.className).toContain("flex-1")
  fireEvent.click(folder)
  await screen.findByRole("button", { name: "Open notes/kickoff-2026-11-20.md" })
})

test("an inserted file keeps the focused row available beyond the first page", async () => {
  const loftd = createTestLoftd()
  for (let i = 0; i < 45; i++) await loftd.files.put(`large/note-${String(i).padStart(2, "0")}`, "note")
  renderFiles(loftd)
  fireEvent.click(await screen.findByRole("button", { name: "Open large" }))
  const last = await screen.findByRole("button", { name: "Open large/note-39" })
  last.focus()
  await loftd.files.put("large/a-new-note", "new")
  await screen.findByRole("button", { name: "Open large/a-new-note" })
  expect(document.activeElement).toBe(last)
  expect(screen.getByRole("button", { name: "Open large/note-39" })).toBe(last)
})
