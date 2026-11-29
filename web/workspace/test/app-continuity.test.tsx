import { createDesktopApi, createFilesApi, createStatusApi, type AcpChannel, type ClientMessage, type FetchLike, type Loftd, type ServerMessage, type WorkspaceStatus } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test, vi } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { workspaceStorageKey } from "../src/state/storage.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { TEST_TENANT } from "./fixtures/fake-status.ts"
import { setViewportWidth } from "./viewport.ts"

const now = "2026-01-02T00:00:00Z"
const meta = (id: string) => ({ id, agent: "loft", title: `Task ${id}`, created: now, updated: now })
const summaries = ["A", "B"].map(id => ({ ...meta(id), busy: false }))

function channel() {
  const sent: ClientMessage[] = []
  const listeners = new Set<(message: ServerMessage) => void>()
  const emit = (message: ServerMessage) => {
    for (const listener of listeners) listener(message)
  }
  const api: AcpChannel = {
    send(message) {
      sent.push(message)
      if (message.type === "session.attach") {
        emit({ type: "session", id: message.id, requestId: message.requestId, session: meta(message.id), busy: false, replay: true })
        emit({ type: "replay.done", id: message.id, requestId: message.requestId })
      }
      return true
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() { listeners.clear() },
  }
  const arrive = () => {
    emit({ type: "agents", defaultAgent: "loft", agents: [{ name: "loft", label: "Loft", default: true, signIn: "gateway" }] })
    emit({ type: "sessions", sessions: summaries })
  }
  return { api, sent, emit, arrive }
}

function renderApp(overrides: Partial<Loftd> = {}) {
  const loftd = { ...createTestLoftd({ delayScale: 0 }), ...overrides }
  return render(() => <LoftdContext value={loftd}><App /></LoftdContext>)
}

function composer() {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Loft" })
}

async function writeMessage(value: string) {
  fireEvent.input(composer(), { target: { value } })
  await waitFor(() => expect(composer().value).toBe(value))
}

async function openTask(id: string) {
  const row = (await screen.findAllByText(`Task ${id}`)).find(element => element.closest("button")?.getAttribute("aria-current") !== "page")?.closest("button")
  if (!row) throw new Error(`Task ${id} row not found`)
  fireEvent.click(row)
  await waitFor(() => expect(screen.getByRole("tab", { name: `Task ${id}` }).getAttribute("aria-selected")).toBe("true"))
}

function attachFile(container: HTMLElement, ...names: string[]) {
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')
  if (!fileInput) throw new Error("File picker missing")
  fireEvent.change(fileInput, { target: { files: names.map(name => new File(["ordinary notes"], name)) } })
}

function fileServer(handle: FetchLike) {
  const calls: string[] = []
  const files = createFilesApi({ fetch: (url, init) => {
    calls.push(url)
    return handle(url, init)
  } })
  return { files, calls }
}

function deferredUpload() {
  const response = Promise.withResolvers<{ status: number; body: string | null }>()
  const server = fileServer(async () => {
    const result = await response.promise
    return new Response(result.body, { status: result.status })
  })
  return {
    ...server,
    complete: () => response.resolve({ status: 201, body: null }),
    fail: () => response.resolve({ status: 500, body: "Upload failed" }),
  }
}

test("keeps the draft while agents are loading and when creation is rejected", async () => {
  const wire = channel()
  renderApp({ sessions: wire.api })
  await writeMessage("Keep this draft")
  expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBe("true")
  fireEvent.keyDown(composer(), { key: "Enter" })
  expect(composer().value).toBe("Keep this draft")

  wire.arrive()
  const send = screen.getByRole("button", { name: "Send" })
  await waitFor(() => expect(send.getAttribute("aria-disabled")).not.toBe("true"))
  fireEvent.click(send)
  const request = wire.sent.find(message => message.type === "session.new")
  if (request?.type !== "session.new") throw new Error("Session creation not sent")
  wire.emit({ type: "error", operation: "session.new", requestId: request.requestId, message: "Agent unavailable" })
  expect(await screen.findByText(/Agent unavailable/)).toBeTruthy()
  expect(composer().value).toBe("Keep this draft")
})

test("a new draft is cleared only when the correlated prompt starts", async () => {
  const wire = channel()
  renderApp({ sessions: wire.api })
  wire.arrive()
  await writeMessage("Start this task")
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).not.toBe("true"))
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  const creation = wire.sent.find(message => message.type === "session.new")
  if (creation?.type !== "session.new") throw new Error("Session creation not sent")
  const key = workspaceStorageKey("loftbox:drafts:v1", TEST_TENANT)
  await waitFor(() => expect(localStorage.getItem(key)).toContain("Start this task"))
  wire.emit({ type: "session", id: "C", requestId: creation.requestId, session: meta("C"), busy: false })
  await waitFor(() => expect(wire.sent.some(message => message.type === "prompt" && message.id === "C")).toBe(true))
  const prompt = wire.sent.find(message => message.type === "prompt" && message.id === "C")
  if (prompt?.type !== "prompt") throw new Error("Prompt not sent")
  expect(localStorage.getItem(key)).toContain("Start this task")
  wire.emit({ type: "turn", id: "C", status: "started", busy: true, requestId: prompt.requestId })
  await waitFor(() => expect(localStorage.getItem(key)).not.toContain("Start this task"))
})

test("an upload that completes after switching tasks updates only its original draft", async () => {
  const wire = channel()
  const upload = deferredUpload()
  const { container } = renderApp({ sessions: wire.api, files: upload.files })
  wire.arrive()
  await openTask("A")
  await writeMessage("Draft A")
  attachFile(container, "notes.txt")
  await waitFor(() => expect(upload.calls).toEqual(["/files/notes.txt"]))
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await openTask("B")
  await writeMessage("Independent draft B")
  upload.complete()
  await waitFor(() => {
    const saved = localStorage.getItem(workspaceStorageKey("loftbox:drafts:v1", TEST_TENANT))
    expect(saved).toContain("notes.txt")
  })
  expect(composer().value).toBe("Independent draft B")
  expect(wire.sent.filter(message => message.type === "prompt")).toEqual([])
  await openTask("A")
  expect(composer().value).toBe("Draft A")
  expect((await screen.findByRole("list", { name: "Files to send" })).textContent).toContain("notes.txt")
})

test("an upload failure cancels the pending send without losing the draft", async () => {
  const wire = channel()
  const upload = deferredUpload()
  const { container } = renderApp({ sessions: wire.api, files: upload.files })
  wire.arrive()
  await openTask("A")
  await writeMessage("Review the attached report")
  attachFile(container, "notes.txt")
  await waitFor(() => expect(upload.calls).toEqual(["/files/notes.txt"]))
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  upload.fail()
  expect(await screen.findByText("Couldn't upload notes.txt")).toBeTruthy()
  expect(wire.sent.filter(message => message.type === "prompt")).toEqual([])
  expect(composer().value).toBe("Review the attached report")
})

test("sending during an upload waits and includes the uploaded file", async () => {
  const wire = channel()
  const upload = deferredUpload()
  const { container } = renderApp({ sessions: wire.api, files: upload.files })
  wire.arrive()
  await openTask("A")
  await writeMessage("Review these notes")
  attachFile(container, "notes.txt")
  await waitFor(() => expect(upload.calls).toEqual(["/files/notes.txt"]))
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  expect(wire.sent.filter(message => message.type === "prompt")).toEqual([])
  upload.complete()
  await waitFor(() => expect(wire.sent.filter(message => message.type === "prompt")).toHaveLength(1))
  const prompt = wire.sent.find(message => message.type === "prompt")
  expect(prompt).toMatchObject({ id: "A", content: expect.arrayContaining([{ type: "text", text: "Review these notes" }, expect.objectContaining({ type: "resource_link", uri: expect.stringContaining("notes.txt") })]) })
})

test("simultaneous uploads both become attachments before a pending send", async () => {
  const wire = channel()
  const upload = deferredUpload()
  const { container } = renderApp({ sessions: wire.api, files: upload.files })
  wire.arrive()
  await openTask("A")
  await writeMessage("Review both notes")
  attachFile(container, "notes-a.txt", "notes-b.txt")
  await waitFor(() => expect(upload.calls).toHaveLength(2))
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  upload.complete()
  await waitFor(() => expect(wire.sent.filter(message => message.type === "prompt")).toHaveLength(1))
  expect(wire.sent.find(message => message.type === "prompt")).toMatchObject({ content: expect.arrayContaining([
    expect.objectContaining({ type: "resource_link", uri: expect.stringContaining("notes-a.txt") }),
    expect.objectContaining({ type: "resource_link", uri: expect.stringContaining("notes-b.txt") }),
  ]) })
})

test("a colliding upload preserves the existing file and attaches a new name", async () => {
  const conditions: (string | null)[] = []
  const server = fileServer(async (url, init) => {
    conditions.push(new Headers(init?.headers).get("If-None-Match"))
    return url === "/files/notes.txt" ? new Response("Already exists", { status: 412 }) : new Response(null, { status: 201 })
  })
  const { container } = renderApp({ files: server.files })
  await screen.findByRole("textbox", { name: "Message Loft" })
  attachFile(container, "notes.txt")
  expect(await screen.findByText("notes (2).txt")).toBeTruthy()
  expect(server.calls.map(decodeURIComponent)).toEqual(["/files/notes.txt", "/files/notes (2).txt"])
  expect(conditions).toEqual(["*", "*"])
})

test("scoped drafts are restored only after workspace identity arrives", async () => {
  const status = Promise.withResolvers<WorkspaceStatus>()
  const base = createTestLoftd({ delayScale: 0 })
  const key = workspaceStorageKey("loftbox:drafts:v1", TEST_TENANT)
  localStorage.setItem(key, JSON.stringify({ new: { text: "Saved for this workspace", attachments: [] } }))
  renderApp({ status: { get: () => status.promise } })
  await screen.findByRole("textbox", { name: "Message Loft" })
  expect(composer().value).toBe("")
  status.resolve(await base.status.get())
  await waitFor(() => expect(composer().value).toBe("Saved for this workspace"))
})

test("resizing the workspace preserves an already opened terminal session", async () => {
  setViewportWidth(1300)
  const base = createTestLoftd({ delayScale: 0 })
  const open = vi.spyOn(base.terminal, "open")
  renderApp({ terminal: base.terminal })
  fireEvent.click(await screen.findByRole("button", { name: "Show desktop and files" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Terminal" }))
  await screen.findByText(/Workspace shell/)
  const session = open.mock.results[0]?.value
  if (!session) throw new Error("Terminal did not open")
  const close = vi.spyOn(session, "close")
  setViewportWidth(900)
  window.dispatchEvent(new Event("resize"))
  await waitFor(() => expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("true"))
  expect(open).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
})

test("watching the desktop stays passive and taking control wakes it first", async () => {
  const starting = Promise.withResolvers<Response>()
  const calls: string[] = []
  const desktop = createDesktopApi({ fetch: (url) => {
    calls.push(url)
    return starting.promise
  } })
  renderApp({ desktop })
  fireEvent.click(await screen.findByRole("button", { name: "Show desktop and files" }))
  const frame = await screen.findByTitle("Workspace desktop")
  expect(calls).toEqual([])
  expect(frame.getAttribute("src")).not.toContain("control=1")
  fireEvent.click(await screen.findByRole("button", { name: "Take control" }))
  expect(calls).toEqual(["/desktop/wake"])
  expect(frame.getAttribute("src")).not.toContain("control=1")
  starting.resolve(new Response(null, { status: 204 }))
  await waitFor(() => expect(frame.getAttribute("src")).toContain("control=1"))
})

test("a failed status poll shows a recoverable error", async () => {
  const base = createTestLoftd({ delayScale: 0 })
  let calls = 0
  const status = createStatusApi({ fetch: async () => {
    calls += 1
    if (calls === 1) return new Response("Connection interrupted", { status: 503 })
    return Response.json(await base.status.get())
  } })
  renderApp({ status })
  expect(await screen.findByText("Couldn't check workspace status.")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Try again" }))
  await waitFor(() => expect(screen.queryByText("Couldn't check workspace status.")).toBeNull())
  expect(calls).toBe(2)
})
