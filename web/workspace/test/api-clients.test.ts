import {
  createDesktopApi,
  createFilesApi,
  createStatusApi,
  createTerminalApi,
  HttpError,
  type FetchLike,
} from "@loftbox/shared/api"
import { expect, test, vi } from "vitest"

type Call = { readonly url: string; readonly method: string; readonly body: BodyInit | null | undefined; readonly headers: Headers }

type Recorder = FetchLike & { readonly calls: readonly Call[] }

function recorder(handler: (call: Call) => Response): Recorder {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", body: init?.body, headers: new Headers(init?.headers) }
    calls.push(call)
    return handler(call)
  }
  return Object.assign(fetch, { calls })
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const FILE_TIME = "2026-01-02T03:04:05Z"

test("maps /status onto the workspace status the views read", async () => {
  const fetch = recorder(() =>
    json(200, {
      ready: true,
      busy: true,
      lastInput: 41,
      agents: [
        { name: "loft", label: "Loft", signIn: "gateway", ready: true, connected: true, default: true, authMethods: [] },
        { name: "byok", label: "Bring your own key", signIn: "user", ready: false, connected: false },
      ],
      account: { tenant: "t_aaaaaaaaaaaaaaaa", email: "admin@corp.test", name: "Ada", portal: "http://portal.loft.test", slot: 0 },
      desktop: { running: true, control: true, lastInput: 17 },
      cua: { ok: false, error: "cua unreachable" },
      disk: { usedBytes: 1024, totalBytes: 4096 },
    }),
  )

  const status = await createStatusApi({ fetch }).get()

  expect(fetch.calls[0]?.url).toBe("/status")
  expect(status).toMatchObject({ ready: true, busy: true, lastInput: 41 })
  expect(status.desktop).toEqual({ ok: true, running: true, control: true, lastInput: 17 })
  expect(status.cua).toEqual({ ok: false, error: "cua unreachable" })
  expect(status.disk).toEqual({ usedBytes: 1024, totalBytes: 4096 })
  expect(status.agents[0]).toMatchObject({ name: "loft", signIn: "gateway", ready: true, connected: true })
  expect(status.agents[1]).toMatchObject({ name: "byok", signIn: "user", ready: false, connected: false })
  expect(status.account).toEqual({ tenant: "t_aaaaaaaaaaaaaaaa", email: "admin@corp.test", name: "Ada", portal: "http://portal.loft.test", slot: 0 })
})

test("a guest that names nobody leaves the account absent instead of half-filled", async () => {
  const fetch = recorder(() => json(200, { ready: true, busy: false, account: { tenant: "" } }))
  const status = await createStatusApi({ fetch }).get()
  expect(status.account).toBeUndefined()
})

test("an authenticated account without an email retains its workspace identity", async () => {
  const account = { tenant: "t_aaaaaaaaaaaaaaaa", email: "", name: "Ada", portal: "http://portal.loft.test", slot: 1 }
  const fetch = recorder(() => json(200, { ready: true, busy: false, account }))
  expect((await createStatusApi({ fetch }).get()).account).toEqual(account)
})

test("maps a pending desktop as unavailable without inventing fields", async () => {
  const fetch = recorder(() => json(200, { ready: false, busy: false }))

  const status = await createStatusApi({ fetch }).get()

  expect(status.desktop).toEqual({ ok: false, running: false, control: false, lastInput: 0 })
  expect(status.cua).toEqual({ ok: false, error: null })
  expect(status.agents).toEqual([])
  expect(status.disk).toEqual({ usedBytes: 0, totalBytes: 0 })
})

test("walks directories into one flat entry list, newest first", async () => {
  const fetch = recorder((call) => {
    if (call.url === "/files/") {
      return json(200, [
        { name: "notes", dir: true, size: 0, mtime: "2026-01-02T03:04:05Z" },
        { name: "sales q3.csv", dir: false, size: 12, mtime: "2026-01-03T03:04:05Z" },
      ])
    }
    return json(200, [{ name: "kick off.md", dir: false, size: 5, mtime: "2026-01-01T00:00:00Z" }])
  })

  const entries = await createFilesApi({ fetch }).list()

  expect(fetch.calls.map((call) => call.url)).toEqual(["/files/", "/files/notes"])
  expect(entries.map((entry) => entry.path)).toEqual(["sales q3.csv", "notes", "notes/kick off.md"])
  expect(entries[0]).toEqual({ path: "sales q3.csv", kind: "file", size: 12, modified: "2026-01-03T03:04:05.000Z" })
  expect(entries[1]?.kind).toBe("dir")
})

test("listDir returns one directory's entries, folders first", async () => {
  const fetch = recorder((call) => {
    if (call.url === "/files/") {
      return json(200, [
        { name: "b.txt", dir: false, size: 2, mtime: "2026-01-02T03:04:05Z" },
        { name: "notes", dir: true, size: 0, mtime: "2026-01-01T00:00:00Z" },
        { name: "a.txt", dir: false, size: 1, mtime: "2026-01-03T03:04:05Z" },
      ])
    }
    return json(200, [{ name: "z.md", dir: false, size: 3, mtime: "2026-01-02T03:04:05Z" }])
  })
  const files = createFilesApi({ fetch })

  expect((await files.listDir("")).map((entry) => entry.path)).toEqual(["notes", "a.txt", "b.txt"])
  expect((await files.listDir("notes")).map((entry) => entry.path)).toEqual(["notes/z.md"])
  expect(fetch.calls.map((call) => call.url)).toEqual(["/files/", "/files/notes"])
})

test("a directory cycle stops at the depth and entry caps", async () => {
  const fetch = recorder(() => json(200, [{ name: "deep", dir: true, size: 0, mtime: "2026-01-02T03:04:05Z" }]))

  const entries = await createFilesApi({ fetch, maxDepth: 2, entryLimit: 8 }).list()

  expect(entries.map((entry) => entry.path)).toEqual(["deep", "deep/deep"])
  expect(fetch.calls.map((call) => call.url)).toEqual(["/files/", "/files/deep"])
})

test("a directory that fails to list does not fail the whole tree", async () => {
  const fetch = recorder((call) =>
    call.url === "/files/" ? json(200, [{ name: "locked", dir: true, size: 0, mtime: FILE_TIME }]) : json(403, { error: "outside the workspace" }),
  )

  const entries = await createFilesApi({ fetch }).list()

  expect(entries.map((entry) => entry.path)).toEqual(["locked"])
})

test("encodes every file URL segment and never escapes the workspace root", async () => {
  const fetch = recorder(() => new Response("file body", { status: 200 }))
  const files = createFilesApi({ fetch })

  expect(files.downloadUrl("notes/hello world.md")).toBe("/files/notes/hello%20world.md")
  expect(files.downloadUrl("")).toBe("/files/")

  expect(await files.read("a b/c#d.txt")).toBe("file body")
  expect(fetch.calls.at(-1)).toMatchObject({ url: "/files/a%20b/c%23d.txt", method: "GET" })

  await files.put("notes/x y.md", "hello")
  expect(fetch.calls.at(-1)).toMatchObject({ url: "/files/notes/x%20y.md", method: "PUT", body: "hello" })

  await files.remove("notes/x y.md")
  expect(fetch.calls.at(-1)).toMatchObject({ url: "/files/notes/x%20y.md", method: "DELETE" })

  expect(() => files.downloadUrl("../secret")).toThrow()
  expect(() => files.read("notes/../../secret")).toThrow()
})

test("notifies subscribers after a local put and a local remove", async () => {
  const fetch = recorder(() => json(200, []))
  const files = createFilesApi({ fetch, pollMs: 60_000 })
  let changes = 0
  const unsubscribe = files.subscribe(() => {
    changes += 1
  })

  await files.put("report.md", "body")
  expect(changes).toBe(1)
  await files.remove("report.md")
  expect(changes).toBe(2)
  unsubscribe()
})

test("a file created after the initial listing is observed on the very first poll", async () => {
  vi.useFakeTimers()
  let name = "first.md"
  const files = createFilesApi({ fetch: async () => json(200, [{ name, dir: false, size: 12, mtime: FILE_TIME }]), pollMs: 100 })
  const listener = vi.fn()
  const stop = files.subscribe(listener)
  try {
    expect(await files.listDir("")).toMatchObject([{ path: "first.md" }])
    name = "second.md"
    await vi.advanceTimersByTimeAsync(100)
    expect(listener).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(listener).toHaveBeenCalledTimes(1)
  } finally {
    stop()
    vi.useRealTimers()
  }
})

test("directory polls validate the prior listing and deliver a change with a single request", async () => {
  vi.useFakeTimers()
  let revision = 1
  const tags: (string | null)[] = []
  const files = createFilesApi({ pollMs: 100, fetch: async (_url, init) => {
    const tag = new Headers(init?.headers).get("If-None-Match")
    tags.push(tag)
    const current = `"revision-${revision}"`
    if (tag === current) return new Response(null, { status: 304, headers: { ETag: current } })
    return new Response(JSON.stringify([{ name: "entry", dir: false, size: revision, mtime: FILE_TIME }]), { headers: { ETag: current } })
  } })
  const updates: number[] = []
  const stop = files.subscribe(() => { void files.listDir("").then((rows) => updates.push(rows[0]!.size)) })
  try {
    expect(await files.listDir("")).toMatchObject([{ size: 1 }])
    await vi.advanceTimersByTimeAsync(100)
    expect(updates).toEqual([])
    revision++
    await vi.advanceTimersByTimeAsync(200)
    expect(updates).toEqual([2])
    expect(tags).toEqual([null, '"revision-1"', '"revision-1"', '"revision-2"'])
    // An independent read still observes edits immediately between polls.
    revision++
    expect(await files.listDir("")).toMatchObject([{ size: 3 }])
    await vi.advanceTimersByTimeAsync(100)
    expect(updates).toEqual([2, 3])
  } finally {
    stop()
    vi.useRealTimers()
  }
})

test("previews are checked separately from downloads and versioned across updates", async () => {
  const fetch = recorder(() => new Response(null, { status: 200 }))
  const files = createFilesApi({ fetch })
  expect(await files.preview("reports/q3 report.html", 4)).toBe("/preview/reports/q3%20report.html?revision=4")
  expect(await files.preview("reports/q3 report.html", 5)).toBe("/preview/reports/q3%20report.html?revision=5")
  expect(fetch.calls.map(({ method, url }) => ({ method, url }))).toEqual([
    { method: "HEAD", url: "/preview/reports/q3%20report.html?revision=4" },
    { method: "HEAD", url: "/preview/reports/q3%20report.html?revision=5" },
  ])
  expect(files.downloadUrl("reports/q3 report.html")).toBe("/files/reports/q3%20report.html")
})

test("text preview rejects a file above its byte limit before reading it", async () => {
  const files = createFilesApi({ fetch: async () => new Response("small fixture", { headers: { "content-length": String(2 * 1024 * 1024 + 1) } }) })
  await expect(files.read("large.txt")).rejects.toMatchObject({ status: 413 })
})

test("uploads are conditional by default and require an explicit overwrite", async () => {
  const fetch = recorder((call) => call.headers.has("If-None-Match") ? json(412, { error: "a file with this name already exists" }) : json(201, {}))
  const files = createFilesApi({ fetch })
  await expect(files.put("report.md", "new report")).rejects.toMatchObject({ status: 412 })
  expect(fetch.calls[0]?.headers.get("If-None-Match")).toBe("*")
  await files.put("report.md", "new report", true)
  expect(fetch.calls[1]?.headers.has("If-None-Match")).toBe(false)
})

test("carries the server's status and error message in an HttpError", async () => {
  const fetch = recorder(() => json(404, { error: "not found" }))

  const error: unknown = await createStatusApi({ fetch })
    .get()
    .catch((reason: unknown) => reason)

  expect(error).toBeInstanceOf(HttpError)
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ status: 404, message: "not found" })
})

test("builds the desktop viewer URL with control only when asked, and a new attempt each time", () => {
  const desktop = createDesktopApi()

  expect(desktop.viewerUrl(false, 0)).toBe("/desktop/")
  expect(desktop.viewerUrl(true, 1)).toBe("/desktop/?control=1&attempt=1")
  expect(desktop.viewerUrl(true, 2)).toBe("/desktop/?control=1&attempt=2")
  expect(createDesktopApi({ basePath: "/viewer/" }).viewerUrl(true, 1)).toBe("/viewer/?control=1&attempt=1")
})

test("opening the viewer is passive, but a manual desktop wake sends an explicit request", async () => {
  const fetch = recorder(() => new Response(null, { status: 202 }))
  const desktop = createDesktopApi({ fetch })
  expect(desktop.viewerUrl(false, 0)).toBe("/desktop/")
  expect(fetch.calls).toEqual([])
  await desktop.wake()
  expect(fetch.calls).toMatchObject([{ method: "POST", url: "/desktop/wake" }])
})

type SocketHandler = (event: Event) => void

class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = FakeSocket.CONNECTING
  binaryType = "blob"
  readonly sent: (string | Uint8Array)[] = []
  private readonly handlers = new Map<string, Set<SocketHandler>>()

  constructor(readonly url: string) {}

  addEventListener(type: string, handler: SocketHandler): void {
    const existing = this.handlers.get(type)
    if (existing) {
      existing.add(handler)
      return
    }
    this.handlers.set(type, new Set([handler]))
  }

  removeEventListener(type: string, handler: SocketHandler): void {
    this.handlers.get(type)?.delete(handler)
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    this.dispatch("close")
  }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.dispatch("open")
  }

  serverClose(): void {
    this.readyState = FakeSocket.CLOSED
    this.dispatch("close")
  }

  deliver(data: ArrayBuffer): void {
    this.dispatch("message", new MessageEvent("message", { data }))
  }

  private dispatch(type: string, event: Event = new Event(type)): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event)
  }
}

test("the terminal sends input as binary frames, resize as text control and reports close", async () => {
  const sockets: FakeSocket[] = []
  const api = createTerminalApi({
    url: "ws://workspace.test/terminal/ws",
    transport: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket as unknown as WebSocket
    },
  })
  const encoder = new TextEncoder()
  const output: string[] = []
  let closes = 0
  const session = api.open(
    (text) => output.push(text),
    () => {
      closes += 1
    },
  )

  session.write("echo hi\r")
  session.resize(100, 30)
  const socket = sockets[0]
  expect(socket?.url).toBe("ws://workspace.test/terminal/ws")
  expect(socket?.binaryType).toBe("arraybuffer")
  expect(socket?.sent).toEqual([])

  socket?.open()
  expect(socket?.sent[0]).toEqual(encoder.encode("echo hi\r"))
  expect(socket?.sent[1]).toBe(JSON.stringify({ type: "resize", cols: 100, rows: 30 }))

  socket?.deliver(encoder.encode("hello\r\n").buffer)
  const accented = encoder.encode("é")
  socket?.deliver(accented.slice(0, 1).buffer as ArrayBuffer)
  socket?.deliver(accented.slice(1, 2).buffer as ArrayBuffer)
  expect(output.join("")).toBe("hello\r\né")

  session.write("ls\r")
  expect(socket?.sent.at(-1)).toEqual(encoder.encode("ls\r"))
  session.resize(80, 24)
  expect(socket?.sent.at(-1)).toBe(JSON.stringify({ type: "resize", cols: 80, rows: 24 }))

  socket?.serverClose()
  expect(closes).toBe(1)
  expect(session.write("not delivered\r")).toBe(false)
  await session.ready
})

test("the terminal never reports a failed handshake as ready", async () => {
  const socket = new FakeSocket("ws://workspace.test/terminal/ws")
  const api = createTerminalApi({ url: socket.url, transport: () => socket as unknown as WebSocket })
  const onClose = vi.fn()
  const session = api.open(() => undefined, onClose)
  socket.serverClose()
  await expect(session.ready).rejects.toThrow("Couldn't connect to the terminal.")
  expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ opened: false }))
  expect(session.write("echo unsent\r")).toBe(false)
})

test("a terminal handshake that never finishes times out and can be retried", async () => {
  vi.useFakeTimers()
  const socket = new FakeSocket("ws://workspace.test/terminal/ws")
  const api = createTerminalApi({ url: socket.url, transport: () => socket as unknown as WebSocket, connectTimeoutMs: 20 })
  const onClose = vi.fn()
  const session = api.open(() => undefined, onClose)
  const rejected = expect(session.ready).rejects.toThrow("Couldn't connect to the terminal.")
  try {
    await vi.advanceTimersByTimeAsync(20)
    await rejected
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ opened: false }))
    expect(socket.readyState).toBe(FakeSocket.CLOSED)
  } finally {
    session.close()
    vi.useRealTimers()
  }
})
