import { connectAcpSocket } from "@loftbox/shared/api"
import type { AcpChannel, ServerMessage } from "@loftbox/shared/api"
import { useDelayedValue } from "@loftbox/shared/effects"
import { classifyError } from "@loftbox/shared/ui/error-notice"
import { deriveWorkspaceLayout } from "@loftbox/shared/ui/layout"
import { createRoot, createSignal, flush, type Accessor } from "solid-js"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { admitUnread, foldNeedsYou, TASK_STATUS_RANK, type TaskStatus } from "../src/state/attention.ts"

type SocketHandler = (event: Event) => void

class TestSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = TestSocket.CONNECTING
  readonly sent: string[] = []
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

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.readyState === TestSocket.CLOSED) return
    this.readyState = TestSocket.CLOSED
    this.dispatch("close")
  }

  open(): void {
    this.readyState = TestSocket.OPEN
    this.dispatch("open")
  }

  drop(): void {
    this.readyState = TestSocket.CLOSED
    this.dispatch("close")
  }

  deliver(data: unknown): void {
    this.dispatch("message", new MessageEvent("message", { data: typeof data === "string" ? data : JSON.stringify(data) }))
  }

  private dispatch(type: string, event: Event = new Event(type)): void {
    const handlers = this.handlers.get(type)
    if (!handlers) return
    for (const handler of handlers) handler(event)
  }
}

let channels: AcpChannel[] = []
let roots: (() => void)[] = []
let sockets: TestSocket[] = []

function transport(url: string): WebSocket {
  const socket = new TestSocket(url)
  sockets.push(socket)
  return socket as unknown as WebSocket
}

function latest(): TestSocket {
  const socket = sockets.at(-1)
  if (!socket) throw new Error("expected connectAcpSocket to create a socket")
  return socket
}

function connect(): AcpChannel {
  const channel = connectAcpSocket("ws://loft.test/acp", transport)
  channels.push(channel)
  return channel
}

function watchPhases(channel: AcpChannel): string[] {
  const phases: string[] = []
  channel.onPhase?.((phase) => phases.push(phase))
  return phases
}

beforeEach(() => {
  vi.useFakeTimers()
  channels = []
  roots = []
  sockets = []
})

afterEach(() => {
  for (const channel of channels) channel.close()
  for (const dispose of roots) dispose()
  vi.useRealTimers()
})

describe("deriveWorkspaceLayout", () => {
  test("folds a narrow viewport into compact with drawer rail and sheet side", () => {
    expect(deriveWorkspaceLayout(320)).toEqual({ variant: "compact", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 640 })
    expect(deriveWorkspaceLayout(639)).toEqual({ variant: "compact", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 640 })
  })

  test("keeps the medium band in drawer and sheet modes with a wider column", () => {
    expect(deriveWorkspaceLayout(640)).toEqual({ variant: "medium", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 768 })
    expect(deriveWorkspaceLayout(1023)).toEqual({ variant: "medium", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 768 })
  })

  test("inlines the rail and the side pane from 1024 upwards", () => {
    expect(deriveWorkspaceLayout(1024)).toEqual({ variant: "expanded", railMode: "inline", sideMode: "inline", contentMaxWidth: 768 })
    expect(deriveWorkspaceLayout(2560)).toEqual({ variant: "expanded", railMode: "inline", sideMode: "inline", contentMaxWidth: 768 })
  })
})

function probe(options: { showMs?: number; minVisibleMs?: number } = {}) {
  const [source, setSource] = createSignal("live")
  let read: Accessor<string> | undefined
  const dispose = createRoot((release) => {
    read = useDelayedValue(source, (value) => value === "live", options.showMs, options.minVisibleMs)
    return release
  })
  roots.push(dispose)
  if (!read) throw new Error("useDelayedValue did not return an accessor")
  const accessor = read
  return { setSource, shown: () => accessor() }
}

function runTimers(ms: number): void {
  vi.advanceTimersByTime(ms)
  flush()
}

describe("useDelayedValue", () => {
  test("waits showMs before revealing a busy state, so short blips never flash", () => {
    const { setSource, shown } = probe({ showMs: 400 })
    expect(shown()).toBe("live")

    setSource("reconnecting")
    flush()
    runTimers(399)
    expect(shown()).toBe("live")

    runTimers(1)
    expect(shown()).toBe("reconnecting")
  })

  test("snaps back to an immediate state without waiting", () => {
    const { setSource, shown } = probe({ showMs: 400, minVisibleMs: 0 })

    setSource("reconnecting")
    flush()
    runTimers(400)
    expect(shown()).toBe("reconnecting")

    setSource("live")
    flush()
    expect(shown()).toBe("live")
  })

  test("holds a busy state for minVisibleMs before an immediate state replaces it", () => {
    const { setSource, shown } = probe({ showMs: 400, minVisibleMs: 400 })

    setSource("reconnecting")
    flush()
    runTimers(400)
    expect(shown()).toBe("reconnecting")

    runTimers(100)
    setSource("live")
    flush()
    expect(shown()).toBe("reconnecting")

    runTimers(299)
    expect(shown()).toBe("reconnecting")

    runTimers(1)
    expect(shown()).toBe("live")
  })

  test("cancels a pending reveal when the healthy state returns first", () => {
    const { setSource, shown } = probe({ showMs: 400 })

    setSource("reconnecting")
    flush()
    runTimers(200)
    setSource("live")
    flush()
    runTimers(1000)
    expect(shown()).toBe("live")
  })
})

describe("classifyError", () => {
  test("summarises transport failures and keeps the raw text for details", () => {
    const refused = classifyError("Error: connect ECONNREFUSED 127.0.0.1:8080")
    expect(refused).toEqual({ summary: "Couldn't reach your workspace right now.", details: "Error: connect ECONNREFUSED 127.0.0.1:8080", retryable: true })
    expect(classifyError("WebSocket connection closed").summary).toBe("Couldn't reach your workspace right now.")
    expect(classifyError("network error while streaming").retryable).toBe(true)
    expect(classifyError("request timed out").summary).toBe("Couldn't reach your workspace right now.")
    expect(classifyError("Failed to fetch").details).toBe("Failed to fetch")
  })

  test("hides stack traces behind a printable summary", () => {
    const raw = "TypeError: Cannot read properties of undefined (reading 'id')\n    at handle (workspace.ts:42:13)\n    at Channel.onmessage (acp.ts:9:1)"
    expect(classifyError(raw)).toEqual({ summary: "Something went wrong while working on this step.", details: raw, retryable: true })
    expect(classifyError("JSON-RPC error -32603").summary).toBe("Something went wrong while working on this step.")
    expect(classifyError("HTTP 502 from gateway").retryable).toBe(true)
  })

  test("folds oversized messages into the generic summary", () => {
    const raw = `${"detail ".repeat(30)}end`
    expect(raw.trim().length).toBeGreaterThan(160)
    expect(classifyError(raw)).toEqual({ summary: "Something went wrong while working on this step.", details: raw, retryable: true })
  })

  test("passes a short user-facing message through verbatim without asking to try again", () => {
    expect(classifyError("  That file is too large to preview.  ")).toEqual({ summary: "That file is too large to preview.", retryable: false })
    expect(classifyError("Choose another model for this session.").retryable).toBe(false)
  })
})

describe("connectAcpSocket", () => {
  test("rejects disconnected sends instead of replaying stale commands on the next socket", () => {
    const channel = connect()
    expect(channel.send({ type: "sessions.list" })).toBe(false)
    expect(channel.send({ type: "session.attach", id: "s1" })).toBe(false)
    expect(latest().sent).toEqual([])

    latest().open()
    expect(latest().sent).toEqual([])

    expect(channel.send({ type: "cancel", id: "s1" })).toBe(true)
    expect(latest().sent.at(-1)).toBe(JSON.stringify({ type: "cancel", id: "s1" }))
    latest().drop()
    expect(channel.send({ type: "prompt", id: "s1", content: [{ type: "text", text: "Continue" }] })).toBe(false)
    vi.advanceTimersByTime(1200)
    latest().open()
    expect(latest().sent).toEqual([])
  })

  test("reports connecting, live and reconnecting as the socket changes", () => {
    const channel = connect()
    const phases = watchPhases(channel)
    expect(phases).toEqual(["connecting"])

    latest().open()
    expect(phases).toEqual(["connecting", "live"])

    latest().drop()
    expect(phases).toEqual(["connecting", "live", "reconnecting"])

    vi.advanceTimersByTime(1200)
    latest().open()
    expect(phases.at(-1)).toBe("live")
  })

  test("delivers parsed server messages and ignores malformed payloads", () => {
    const channel = connect()
    const received: ServerMessage[] = []
    channel.subscribe((message) => received.push(message))
    latest().open()

    latest().deliver({ type: "agents", agents: [{ name: "loft", label: "Loft", default: true }] })
    latest().deliver("not json")
    latest().deliver("null")
    latest().deliver({ type: "sessions", sessions: [] })
    expect(received.map((message) => message.type)).toEqual(["agents", "sessions"])
  })

  test("requests grouped history and delivers its events in order before live traffic", () => {
    const channel = connect()
    const received: ServerMessage[] = []
    channel.subscribe((message) => received.push(message))
    latest().open()
    channel.send({ type: "session.attach", id: "s", requestId: "open" })
    expect(JSON.parse(latest().sent[0]!)).toEqual({ type: "session.attach", id: "s", requestId: "open", batchReplay: true })
    const first = { type: "turn", id: "s", status: "started", replay: true }
    const last = { type: "turn", id: "s", status: "finished", replay: true }
    const done = { type: "replay.done", id: "s", requestId: "open" }
    const live = { type: "turn", id: "s", status: "started" }
    latest().deliver({ type: "replay.batch", events: [first, null, live, last] })
    latest().deliver(done)
    latest().deliver(live)
    expect(received).toEqual([first, last, done, live])
  })

  test("retries an unexpected close with capped jittered exponential backoff", () => {
    connect()
    latest().open()
    expect(sockets).toHaveLength(1)

    latest().drop()
    vi.advanceTimersByTime(1200)
    expect(sockets).toHaveLength(2)

    latest().drop()
    vi.advanceTimersByTime(900)
    expect(sockets).toHaveLength(2)
    vi.advanceTimersByTime(1200)
    expect(sockets).toHaveLength(3)

    latest().open()
    vi.advanceTimersByTime(30_000)
    latest().drop()
    vi.advanceTimersByTime(1100)
    expect(sockets).toHaveLength(4)
  })

  test("never creates a duplicate socket while one is connecting or open", () => {
    const channel = connect()
    expect(sockets).toHaveLength(1)
    channel.reconnect?.()
    expect(sockets).toHaveLength(1)
    latest().open()
    channel.reconnect?.()
    expect(sockets).toHaveLength(1)
  })

  test("reconnects immediately when the browser comes online", () => {
    connect()
    latest().open()
    latest().drop()
    expect(sockets).toHaveLength(1)

    window.dispatchEvent(new Event("online"))
    expect(sockets).toHaveLength(2)
    expect(latest().readyState).toBe(TestSocket.CONNECTING)
  })

  test("reconnects immediately when a hidden document becomes visible", () => {
    connect()
    latest().open()
    latest().drop()
    expect(sockets).toHaveLength(1)

    document.dispatchEvent(new Event("visibilitychange"))
    expect(sockets).toHaveLength(2)
  })

  test("close() cancels retries, detaches wake listeners and stops phase reports", () => {
    const channel = connect()
    const phases = watchPhases(channel)
    latest().open()
    latest().drop()

    channel.close()
    const count = phases.length
    vi.advanceTimersByTime(60_000)
    window.dispatchEvent(new Event("online"))
    document.dispatchEvent(new Event("visibilitychange"))

    expect(sockets).toHaveLength(1)
    expect(latest().readyState).toBe(TestSocket.CLOSED)
    expect(phases).toHaveLength(count)
  })
})

describe("task attention", () => {
  test("ranks approvals ahead of settled work", () => {
    const ordered = (Object.keys(TASK_STATUS_RANK) as TaskStatus[]).toSorted((left, right) => TASK_STATUS_RANK[left] - TASK_STATUS_RANK[right])
    expect(ordered).toEqual(["approval", "waiting-user", "unknown", "failed", "working", "unread", "idle", "settled"])
    expect(TASK_STATUS_RANK.approval).toBeLessThan(TASK_STATUS_RANK.working)
    expect(TASK_STATUS_RANK.settled).toBeGreaterThan(TASK_STATUS_RANK.idle)
  })

  test("only admits unread when a session finishes away from the active view", () => {
    expect(admitUnread({ activeId: "other", sessionId: "s1", settled: false, wasBusy: false, nowBusy: false })).toEqual({ admit: false, reason: "not-finished" })
    expect(admitUnread({ activeId: "other", sessionId: "s1", settled: false, wasBusy: true, nowBusy: true })).toEqual({ admit: false, reason: "not-finished" })
    expect(admitUnread({ activeId: "s1", sessionId: "s1", settled: true, wasBusy: true, nowBusy: false })).toEqual({ admit: false, reason: "viewed-here" })
    expect(admitUnread({ activeId: null, sessionId: "s1", settled: true, wasBusy: true, nowBusy: false })).toEqual({ admit: false, reason: "settled-folded" })
    expect(admitUnread({ activeId: null, sessionId: "s1", settled: false, wasBusy: true, nowBusy: false })).toEqual({ admit: true })
  })

  test("puts approvals first and never folds them away", () => {
    const items = [
      { id: "a", approval: false },
      { id: "b", approval: true },
      { id: "c", approval: false },
      { id: "d", approval: true },
      { id: "e", approval: true },
      { id: "f", approval: true },
      { id: "g", approval: true },
      { id: "h", approval: true },
      { id: "i", approval: true },
    ]
    const folded = foldNeedsYou(items, (item) => item.approval, null, 5)
    expect(folded.visible.slice(0, 7).map((item) => item.id)).toEqual(["b", "d", "e", "f", "g", "h", "i"])
    expect(folded.visible).toHaveLength(7)
    expect(folded.hiddenCount).toBe(2)
  })

  test("keeps a small overflow visible instead of folding a single row", () => {
    const items = [
      { id: "a", approval: false },
      { id: "b", approval: false },
      { id: "c", approval: false },
      { id: "d", approval: false },
      { id: "e", approval: false },
      { id: "f", approval: false },
    ]
    const folded = foldNeedsYou(items, () => false, null, 5)
    expect(folded).toEqual({ visible: items, hiddenCount: 0 })
  })

  test("keeps the focused row visible when it falls outside the slice", () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, approval: false }))
    const folded = foldNeedsYou(items, () => false, "s8", 5)
    expect(folded.visible.map((item) => item.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s8"])
    expect(folded.hiddenCount).toBe(4)
  })

  test("does not duplicate a focused row already inside the slice", () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, approval: false }))
    const folded = foldNeedsYou(items, () => false, "s2", 5)
    expect(folded.visible.map((item) => item.id)).toEqual(["s0", "s1", "s2", "s3", "s4"])
    expect(folded.hiddenCount).toBe(5)
  })
})
