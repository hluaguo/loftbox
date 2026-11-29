import { createFilesApi, createTerminalApi, type FetchLike, type Loftd } from "@loftbox/shared/api"
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal, flush } from "solid-js"
import { expect, test, vi } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { FilePreview } from "../src/views/file-preview.tsx"
import { SidePane, type SideTab } from "../src/views/side-pane.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

const base = () => createTestLoftd({ delayScale: 0 })
const noop = () => undefined

function entryAt<T>(items: readonly T[], index: number): T {
  const item = items.at(index)
  if (item === undefined) throw new Error(`No fixture at index ${index}`)
  return item
}

function renderPreview(loftd: Loftd, path: string) {
  return render(() => (
    <LoftdContext value={loftd}>
      <FilePreview path={path} onShowInFiles={noop} />
    </LoftdContext>
  ))
}

function renderSide(loftd: Loftd, tab: () => SideTab = () => "terminal", open: () => boolean = () => true) {
  return render(() => (
    <LoftdContext value={loftd}>
      <SidePane
        open={open()}
        tab={tab()}
        onTab={noop}
        onClose={noop}
        agent="Loft"
        agentBusy={false}
        highlightFile={null}
        onOpenFile={noop}
        desktopWanted={false}
        desktopAttempt={0}
        desktopControl="watching"
        onTakeDesktop={noop}
        onHandBackDesktop={noop}
        onViewerControl={noop}
      />
    </LoftdContext>
  ))
}

test("a late older preview read never replaces the newer revision already displayed", async () => {
  const loftd = base()
  const readRequests: ReturnType<typeof Promise.withResolvers<string>>[] = []
  let notify: () => void = noop
  const files = {
    ...loftd.files,
    read: (_path: string) => {
      const response = Promise.withResolvers<string>()
      readRequests.push(response)
      return response.promise
    },
    subscribe(listener: () => void) {
      notify = listener
      return () => { notify = noop }
    },
  }
  renderPreview({ ...loftd, files }, "report.txt")
  await waitFor(() => expect(readRequests).toHaveLength(1))
  entryAt(readRequests, 0).resolve("Initial report")
  expect(await screen.findByText("Initial report")).toBeTruthy()

  notify()
  notify()
  expect(readRequests).toHaveLength(3)
  entryAt(readRequests, 2).resolve("Newest saved report")
  expect(await screen.findByText("Newest saved report")).toBeTruthy()

  const older = entryAt(readRequests, 1)
  older.resolve("Older report snapshot")
  await older.promise
  await Promise.resolve()
  flush()
  const outcome = {
    newestDisplayed: screen.queryByText("Newest saved report") !== null,
    olderDisplayed: screen.queryByText("Older report snapshot") !== null,
  }
  expect(outcome).toEqual({ newestDisplayed: true, olderDisplayed: false })
})

test("a nested preview observes revisions when the previously polled root is unchanged", async () => {
  vi.useFakeTimers()
  try {
    const oldTime = "2026-11-20T12:00:00Z"
    const newTime = "2026-11-20T12:05:00Z"
    let version = "Nested report before revision"
    let modified = oldTime
    const requests: string[] = []
    const fetch: FetchLike = async (url) => {
      requests.push(url)
      switch (url) {
        case "/files/":
          return Response.json([{ name: "notes", dir: true, size: 0, mtime: oldTime }])
        case "/files/notes":
          return Response.json([{ name: "report.txt", dir: false, size: version.length, mtime: modified }])
        case "/files/notes/report.txt":
          return new Response(version, { status: 200 })
        default:
          return new Response("Not found", { status: 404 })
      }
    }
    const files = createFilesApi({ fetch, pollMs: 100 })
    renderPreview({ ...base(), files }, "notes/report.txt")
    await vi.advanceTimersByTimeAsync(0)
    flush()
    expect(screen.queryByText("Nested report before revision")).toBeTruthy()

    await vi.advanceTimersByTimeAsync(400)
    expect(requests.filter(url => url === "/files/" || url === "/files/notes").length).toBeGreaterThanOrEqual(2)
    const baselineRequests = requests.length
    version = "Nested report after revision"
    modified = newTime
    await vi.advanceTimersByTimeAsync(500)
    flush()
    expect(requests.length).toBeGreaterThan(baselineRequests)
    const outcome = {
      updatedDisplayed: screen.queryByText("Nested report after revision") !== null,
      staleDisplayed: screen.queryByText("Nested report before revision") !== null,
      requestsAfterEdit: requests.slice(baselineRequests),
    }
    expect(outcome).toMatchObject({ updatedDisplayed: true, staleDisplayed: false })
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

class LocalTerminalSocket extends EventTarget {
  binaryType = ""
  readyState: number = WebSocket.CONNECTING
  readonly sent: unknown[] = []
  send(data: unknown) { this.sent.push(data) }
  connect() { this.readyState = WebSocket.OPEN; this.dispatchEvent(new Event("open")) }
  close() { this.readyState = WebSocket.CLOSED; this.dispatchEvent(new CloseEvent("close", { code: 1006 })) }
}

function terminalFixture() {
  const sockets: LocalTerminalSocket[] = []
  const terminal = createTerminalApi({
    url: "ws://workspace.test/terminal/ws",
    transport() {
      const socket = new LocalTerminalSocket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    },
  })
  return { sockets, terminal }
}

test("a terminal disconnect preserves the composing command and offers recovery", async () => {
  const { sockets, terminal } = terminalFixture()
  renderSide({ ...base(), terminal })
  const input = await screen.findByRole("textbox", { name: "Terminal input" }) as HTMLInputElement
  await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
  const socket = entryAt(sockets, -1)
  socket.connect()
  fireEvent.input(input, { target: { value: "echo keep this command" } })
  await waitFor(() => expect(input.value).toBe("echo keep this command"))
  socket.close()
  expect((await screen.findByRole("alert")).textContent).toContain("Disconnected from the terminal.")
  const before = socket.sent.length

  const form = input.closest("form")
  if (!form) throw new Error("The terminal input has no form")
  if (!input.disabled && input.getAttribute("aria-disabled") !== "true") fireEvent.submit(form)
  await Promise.resolve()
  flush()

  const outcome = {
    draft: input.value,
    writesAfterClose: socket.sent.length - before,
    reconnectAvailable: screen.queryByRole("button", { name: /reconnect|restart terminal|new terminal|start terminal/i }) !== null,
  }
  expect(outcome).toEqual({ draft: "echo keep this command", writesAfterClose: 0, reconnectAvailable: true })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  await waitFor(() => expect(sockets).toHaveLength(2))
  sockets[1]?.connect()
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull())
  fireEvent.submit(form)
  await waitFor(() => expect(input.value).toBe(""))
  expect(sockets[1]?.sent).toContainEqual(new TextEncoder().encode("echo keep this command\r"))
})

test("Show in files navigates to the preview's directory when Files is already open", async () => {
  setViewportWidth(1300)
  const loftd = base()
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  fireEvent.click(await screen.findByRole("button", { name: "Show desktop and files" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Files" }))
  fireEvent.click(await screen.findByRole("button", { name: "Open q3-sales-summary.md" }))
  expect(await screen.findByText(/Revenue grew 6.4% quarter over quarter/)).toBeTruthy()

  for (let i = 0; i < 2; i += 1) {
    fireEvent.click(await screen.findByRole("button", { name: "Open notes" }))
    expect(await screen.findByRole("button", { name: "Open notes/kickoff-2026-11-20.md" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "notes" }).getAttribute("aria-current")).toBe("page")

    fireEvent.click(await screen.findByRole("button", { name: "Show in files" }))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Your files" }).getAttribute("aria-current")).toBe("page")
      expect(screen.getByRole("button", { name: "Open q3-sales-summary.md" })).toBeTruthy()
      expect(screen.queryByRole("button", { name: "notes" })).toBeNull()
    })
  }
})

test("a stale image event cannot invalidate a newer preview", async () => {
  const loftd = base()
  let notify: () => void = noop
  const files = {
    ...loftd.files,
    preview: async (path: string, revision: number) => `/preview/${path}?revision=${revision}`,
    subscribe(listener: () => void) {
      notify = listener
      return () => { notify = noop }
    },
  }
  renderPreview({ ...loftd, files }, "diagram.png")
  const first = await screen.findByRole("img", { name: "diagram.png" })
  expect(first.getAttribute("src")).toBe("/preview/diagram.png?revision=1")
  fireEvent.load(first)
  notify()
  await waitFor(() => expect(screen.getByRole("img", { name: "diagram.png" }).getAttribute("src")).toBe("/preview/diagram.png?revision=2"))
  const next = screen.getByRole("img", { name: "diagram.png" })
  fireEvent.error(first)
  fireEvent.load(next)
  await waitFor(() => {
    expect(next.classList.contains("invisible")).toBe(false)
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

test("failed directory navigation removes previous rows and supports retrying the new folder", async () => {
  const mtime = "2026-11-20T12:00:00Z"
  let failed = true
  const files = createFilesApi({ fetch: async (url) => {
    if (url === "/files/") return Response.json([
      { name: "notes", dir: true, size: 0, mtime },
      { name: "root-report.md", dir: false, size: 12, mtime },
    ])
    if (failed) return Response.json({ error: "listing failed" }, { status: 500 })
    return Response.json([{ name: "report.md", dir: false, size: 10, mtime }])
  }, pollMs: 60_000 })
  renderSide({ ...base(), files }, () => "files")
  await screen.findByRole("button", { name: "Open root-report.md" })
  fireEvent.click(screen.getByRole("button", { name: "Open notes" }))
  expect(await screen.findByText("Couldn't open this folder")).toBeTruthy()
  expect(screen.getByRole("button", { name: "notes" }).getAttribute("aria-current")).toBe("page")
  expect(screen.queryByRole("button", { name: "Open root-report.md" })).toBeNull()
  failed = false
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(await screen.findByRole("button", { name: "Open notes/report.md" })).toBeTruthy()
})

async function pickFile(file: File) {
  const panel = await screen.findByRole("tabpanel", { name: "Files" })
  const picker = panel.querySelector<HTMLInputElement>('input[type="file"]')
  if (!picker) throw new Error("The files panel has no upload input")
  fireEvent.change(picker, { target: { files: [file] } })
}

test("upload collisions preserve the existing file until the user confirms replacement", async () => {
  const loftd = base()
  const path = "q3-sales-summary.md"
  const original = await loftd.files.read(path)
  renderSide(loftd, () => "files")
  await pickFile(new File(["new report"], path, { type: "text/markdown" }))
  const keep = await screen.findByRole("button", { name: `Keep existing ${path}` })
  expect(await loftd.files.read(path)).toBe(original)
  fireEvent.click(keep)
  await waitFor(() => expect(screen.queryByText(`Replace ${path}?`)).toBeNull())
  await pickFile(new File(["replacement report"], path, { type: "text/markdown" }))
  fireEvent.click(await screen.findByRole("button", { name: `Replace ${path}` }))
  await waitFor(async () => expect(await loftd.files.read(path)).toBe("replacement report"))
})

test("failed file uploads are displayed instead of disappearing", async () => {
  const loftd = base()
  const files = { ...loftd.files, put: async () => { throw new Error("Upload failed") } }
  renderSide({ ...loftd, files }, () => "files")
  await pickFile(new File(["report"], "report.md", { type: "text/markdown" }))
  expect(await screen.findByText("Couldn't upload report.md")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Open report.md" })).toBeNull()
})

test("the terminal is opened only when first shown and survives later tab switches", async () => {
  const loftd = base()
  const { sockets, terminal } = terminalFixture()
  const [shown, setShown] = createSignal(false)
  const [tab, setTab] = createSignal<SideTab>("terminal")
  render(() => (
    <LoftdContext value={{ ...loftd, terminal }}>
      <SidePane open={shown()} tab={tab()} onTab={noop} onClose={noop} agent="Loft" agentBusy={false} highlightFile={null} onOpenFile={noop} desktopWanted={false} desktopAttempt={0} desktopControl="watching" onTakeDesktop={noop} onHandBackDesktop={noop} onViewerControl={noop} />
    </LoftdContext>
  ))
  expect(sockets).toHaveLength(0)
  setShown(true)
  expect(await screen.findByRole("textbox", { name: "Terminal input" })).toBeTruthy()
  expect(sockets).toHaveLength(1)
  setTab("files")
  expect(await screen.findByRole("list", { name: "Workspace files" })).toBeTruthy()
  setTab("terminal")
  expect(await screen.findByRole("textbox", { name: "Terminal input" })).toBeTruthy()
  expect(sockets).toHaveLength(1)
})
