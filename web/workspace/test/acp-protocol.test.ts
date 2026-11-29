import type { SessionConfigOption } from "@agentclientprotocol/sdk"
import type { AcpChannel, ClientMessage, ServerMessage } from "@loftbox/shared/api"
import { createRoot, flush } from "solid-js"
import { expect, test } from "vitest"
import { createWorkspace, needsYouReason, statusOf, type Workspace } from "../src/state/workspace.ts"

class FakeChannel implements AcpChannel {
  readonly sent: ClientMessage[] = []
  private listeners: ((message: ServerMessage) => void)[] = []

  send(message: ClientMessage): void {
    this.sent.push(message)
  }

  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter((current) => current !== listener)
    }
  }

  close(): void {
    this.listeners = []
  }

  deliver(message: ServerMessage): void {
    for (const listener of this.listeners) listener(message)
  }
}

function mount(channel: AcpChannel): { readonly workspace: Workspace; readonly dispose: () => void } {
  const created = createRoot((stop) => ({ workspace: createWorkspace(channel), stop }))
  return { workspace: created.workspace, dispose: created.stop }
}

const CREATED = "2026-01-02T03:04:05.000Z"

function meta(id: string, title: string) {
  return { id, agent: "loft", agentSessionId: `agent-${id}`, title, created: CREATED, updated: CREATED }
}

const CONFIG: readonly SessionConfigOption[] = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "balanced",
    options: [{ value: "balanced", name: "Balanced" }],
  },
]

function startedSession(channel: FakeChannel, id: string, title: string, busy = false): void {
  channel.deliver({ type: "session", id, session: meta(id, title), configOptions: CONFIG, busy })
  flush()
}

test("agents carries the default agent and the per-agent sign-in state", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  channel.deliver({
    type: "agents",
    defaultAgent: "claude",
    agents: [
      { name: "loft", label: "Loft", default: false, signIn: "gateway", ready: true, connected: true },
      { name: "claude", label: "Claude Code", default: false, signIn: "user", ready: false, connected: false },
    ],
  })
  flush()

  expect(workspace.state.agents.map((agent) => agent.name)).toEqual(["loft", "claude"])
  expect(workspace.state.agents.find((agent) => agent.default)?.name).toBe("claude")
  expect(workspace.state.agents[1]).toMatchObject({ signIn: "user", ready: false, connected: false })
  dispose()
})

test("session.new swaps the pending task for the created session and sends the queued prompt", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  workspace.start("loft", { text: "Check competitor pricing", attachments: [] })
  flush()

  expect(channel.sent[0]).toEqual({ type: "sessions.list" })
  expect(channel.sent[1]).toEqual({ type: "session.new", agent: "loft", title: "Check competitor pricing" })
  expect(workspace.state.pendingNew).not.toBeNull()

  startedSession(channel, "s1", "Check competitor pricing")

  expect(workspace.state.pendingNew).toBeNull()
  expect(workspace.state.activeId).toBe("s1")
  expect(workspace.state.sessions[0]).toMatchObject({ id: "s1", agent: "loft", title: "Check competitor pricing", busy: false })
  expect(workspace.state.views["s1"]?.running).toBe(true)
  expect(workspace.state.views["s1"]?.config.map((option) => option.id)).toEqual(["model"])
  expect(channel.sent.at(-1)).toMatchObject({
    type: "prompt",
    id: "s1",
    content: [{ type: "text", text: "Check competitor pricing" }],
  })
  dispose()
})

test("session.attach seeds the view from the server's session metadata", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  workspace.open("s2")
  flush()
  expect(channel.sent.at(-1)).toEqual({ type: "session.attach", id: "s2" })

  startedSession(channel, "s2", "Competitor pricing", true)

  expect(workspace.state.activeId).toBe("s2")
  expect(workspace.state.sessions).toHaveLength(1)
  expect(workspace.state.sessions[0]).toMatchObject({ id: "s2", busy: true, title: "Competitor pricing" })
  expect(workspace.state.views["s2"]).toMatchObject({ running: true })
  expect(workspace.state.views["s2"]?.config).toHaveLength(1)
  dispose()
})

test("a started turn keeps running and only a finished turn clears it and resumes the queue", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  workspace.prompt("s1", { text: "first", attachments: [] })
  channel.deliver({ type: "turn", id: "s1", status: "started", busy: true })
  flush()
  expect(workspace.state.views["s1"]).toMatchObject({ running: true })
  expect(workspace.state.sessions[0]?.busy).toBe(true)
  expect(workspace.state.unread["s1"]).toBeUndefined()

  workspace.prompt("s1", { text: "second", attachments: [] })
  flush()
  expect(workspace.state.views["s1"]?.queue).toHaveLength(1)

  channel.deliver({ type: "update", id: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } } })
  channel.deliver({ type: "turn", id: "s1", status: "finished", stopReason: "end_turn", busy: false })
  flush()

  expect(workspace.state.views["s1"]?.running).toBe(true)
  expect(workspace.state.views["s1"]?.queue).toHaveLength(0)
  expect(channel.sent.at(-1)).toMatchObject({ type: "prompt", id: "s1", content: [{ type: "text", text: "second" }] })

  channel.deliver({ type: "turn", id: "s1", status: "finished", stopReason: "end_turn", busy: false })
  flush()
  expect(workspace.state.views["s1"]?.running).toBe(false)
  expect(workspace.state.sessions[0]?.busy).toBe(false)
  dispose()
})

test("a cancelled turn stops the queue and records that the turn was stopped", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  workspace.prompt("s1", { text: "first", attachments: [] })
  channel.deliver({ type: "turn", id: "s1", status: "started", busy: true })
  workspace.prompt("s1", { text: "second", attachments: [] })
  flush()
  const sentBefore = channel.sent.length

  channel.deliver({ type: "turn", id: "s1", status: "cancelled", stopReason: "cancelled", busy: false })
  flush()

  expect(workspace.state.views["s1"]?.running).toBe(false)
  expect(workspace.state.views["s1"]?.items.at(-1)).toMatchObject({ kind: "stopped" })
  expect(workspace.state.views["s1"]?.queue).toHaveLength(1)
  expect(channel.sent).toHaveLength(sentBefore)
  dispose()
})

test("a turn that errors finishes the turn and shows the server's reason", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  workspace.prompt("s1", { text: "first", attachments: [] })
  channel.deliver({ type: "turn", id: "s1", status: "started", busy: true })
  channel.deliver({ type: "turn", id: "s1", status: "error", error: "401 invalid api key", busy: false })
  flush()

  expect(workspace.state.views["s1"]?.running).toBe(false)
  expect(workspace.state.views["s1"]?.items.at(-1)).toMatchObject({ kind: "error", message: "401 invalid api key" })
  dispose()
})

test("a socket error message clears the running turn and keeps an error item", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  workspace.prompt("s1", { text: "first", attachments: [] })
  channel.deliver({ type: "error", id: "s1", message: "invalid prompt content" })
  flush()

  expect(workspace.state.views["s1"]?.running).toBe(false)
  expect(workspace.state.views["s1"]?.items.at(-1)).toMatchObject({ kind: "error", message: "invalid prompt content" })
  dispose()
})

test("authenticated marks the agent it signed in as connected", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  channel.deliver({
    type: "agents",
    defaultAgent: "loft",
    agents: [
      { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true },
      { name: "byok", label: "Bring your own key", default: false, signIn: "user", ready: true, connected: false },
    ],
  })
  flush()

  channel.deliver({ type: "authenticated", agent: "byok", methodId: "browser", ok: true })
  flush()
  expect(workspace.state.agents[1]?.connected).toBe(true)
  expect(workspace.state.agents[0]?.connected).toBe(true)

  channel.deliver({ type: "authenticated", agent: "byok", methodId: "browser", ok: false })
  flush()
  expect(workspace.state.agents[1]?.connected).toBe(true)
  dispose()
})

test("a re-attach clears the timeline the server is about to replay", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  channel.deliver({ type: "update", id: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from the log" } } })
  flush()
  expect(workspace.state.views["s1"]?.items).toHaveLength(1)

  startedSession(channel, "s1", "Pricing")
  expect(workspace.state.views["s1"]?.items).toHaveLength(0)
  expect(workspace.state.views["s1"]?.config).toHaveLength(1)
  dispose()
})

test("a finished turn on another task marks it unread, and new work unfolds it from settled", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")
  channel.deliver({ type: "sessions", sessions: [{ id: "s2", agent: "loft", title: "Report", created: CREATED, updated: CREATED, busy: false }] })
  flush()

  workspace.settle("s2")
  channel.deliver({ type: "turn", id: "s2", status: "started", busy: true })
  channel.deliver({ type: "turn", id: "s2", status: "finished", stopReason: "end_turn", busy: false })
  flush()

  expect(workspace.state.settled["s2"]).toBeUndefined()
  expect(workspace.state.unread["s2"]).toBe(true)
  expect(workspace.state.unread["s1"]).toBeUndefined()
  expect(workspace.state.views["s2"]).toBeUndefined()
  dispose()
})

test("a listed pending permission ranks approval until the request is answered or the turn ends", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  const pending = { id: "s1", agent: "loft", title: "Pricing", created: CREATED, updated: CREATED, busy: true, pendingPermission: { requestId: "p1", title: "Save notes.md" } }
  const first = () => {
    const [row] = workspace.state.sessions
    if (!row) throw new Error("no session")
    return row
  }

  channel.deliver({ type: "sessions", sessions: [pending] })
  flush()
  expect(statusOf(workspace.state, first())).toBe("approval")
  expect(needsYouReason(workspace.state, first())).toBe("Approval needed")

  workspace.answer("s1", "p1", "allow")
  flush()
  expect(workspace.state.sessions[0]?.pendingPermission).toBeUndefined()
  expect(statusOf(workspace.state, first())).toBe("working")

  channel.deliver({ type: "sessions", sessions: [pending] })
  flush()
  expect(statusOf(workspace.state, first())).toBe("approval")

  channel.deliver({ type: "turn", id: "s1", status: "finished", stopReason: "end_turn", busy: false })
  flush()
  expect(workspace.state.sessions[0]?.pendingPermission).toBeUndefined()
  expect(statusOf(workspace.state, first())).not.toBe("approval")
  dispose()
})
