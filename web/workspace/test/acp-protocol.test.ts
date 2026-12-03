import type { SessionConfigOption } from "@agentclientprotocol/sdk"
import type { AcpChannel, ClientMessage, ConnectionPhase, ServerMessage } from "@loftbox/shared/api"
import { createMemoryVaultKeys } from "@loftbox/shared/api"
import { createRoot, flush } from "solid-js"
import { expect, test, vi } from "vitest"
import { createWorkspace, needsYouReason, pendingPermission, statusOf, type Workspace } from "../src/state/workspace.ts"

class FakeChannel implements AcpChannel {
  readonly sent: ClientMessage[] = []
  private listeners: ((message: ServerMessage) => void)[] = []
  private phaseListeners = new Set<(phase: ConnectionPhase) => void>()

  send(message: ClientMessage): void {
    this.sent.push(message)
  }

  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter((current) => current !== listener)
    }
  }

  onPhase(listener: (phase: ConnectionPhase) => void): () => void {
    this.phaseListeners.add(listener)
    return () => this.phaseListeners.delete(listener)
  }

  setPhase(phase: ConnectionPhase): void {
    for (const listener of this.phaseListeners) listener(phase)
  }

  last<T extends ClientMessage["type"]>(type: T): Extract<ClientMessage, { type: T }> {
    const found = this.sent.findLast((message) => message.type === type)
    if (!found) throw new Error(`missing ${type} request`)
    return found as Extract<ClientMessage, { type: T }>
  }

  close(): void {
    this.listeners = []
    this.phaseListeners.clear()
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

test("new tasks receive distinct request IDs on private HTTP origins", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  const getRandomValues = crypto.getRandomValues.bind(crypto)
  vi.stubGlobal("crypto", { getRandomValues })
  try {
    workspace.start("loft", { text: "First task", attachments: [] })
    const first = channel.last("session.new").requestId
    channel.deliver({ type: "session", id: "first", session: meta("first", "First task"), requestId: first })
    workspace.start("loft", { text: "Second task", attachments: [] })
    const second = channel.last("session.new").requestId
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
  } finally {
    vi.unstubAllGlobals()
    dispose()
  }
})

test("session.new swaps the pending task for the created session and sends the queued prompt", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  let accepted = false
  workspace.start("loft", { text: "Check competitor pricing", attachments: [] }, () => { accepted = true })
  flush()

  expect(channel.sent[0]).toEqual({ type: "sessions.list" })
  const request = channel.last("session.new")
  expect(request).toMatchObject({ type: "session.new", agent: "loft", title: "Check competitor pricing", requestId: expect.any(String) })
  expect(workspace.state.pendingNew).not.toBeNull()

  channel.deliver({ type: "session", id: "s1", session: meta("s1", "Check competitor pricing"), configOptions: CONFIG, busy: false, requestId: request.requestId })
  flush()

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
  expect(accepted).toBe(false)
  channel.deliver({ type: "turn", id: "s1", status: "started", busy: true, requestId: channel.last("prompt").requestId })
  flush()
  expect(accepted).toBe(true)
  dispose()
})

test("session.attach seeds the view from the server's session metadata", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)

  workspace.open("s2")
  flush()
  expect(channel.sent.at(-1)).toMatchObject({ type: "session.attach", id: "s2", requestId: expect.any(String) })

  startedSession(channel, "s2", "Competitor pricing", true)

  expect(workspace.state.activeId).toBe("s2")
  expect(workspace.state.sessions).toHaveLength(1)
  expect(workspace.state.sessions[0]).toMatchObject({ id: "s2", busy: true, title: "Competitor pricing" })
  expect(workspace.state.views["s2"]).toMatchObject({ running: true })
  expect(workspace.state.views["s2"]?.config).toHaveLength(1)
  dispose()
})

test("opening a discovered native task retries history without submitting a prompt", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  const saved = { ...meta("native-1", "Native report"), agent: "codex" }
  channel.deliver({ type: "sessions", sessions: [{ ...saved, busy: false, historyPending: true }] })
  flush()
  workspace.open(saved.id)
  flush()
  const first = channel.last("session.attach")
  channel.deliver({ type: "error", id: saved.id, operation: "session.attach", requestId: first.requestId, message: "History unavailable" })
  flush()
  expect(workspace.state.views[saved.id]?.actionError).toBe("History unavailable")
  workspace.retryAttach(saved.id)
  flush()
  const retry = channel.last("session.attach")
  expect(retry.requestId).not.toBe(first.requestId)
  channel.deliver({ type: "session", id: saved.id, session: saved, configOptions: CONFIG, busy: false, requestId: retry.requestId, replay: true })
  channel.deliver({ type: "update", id: saved.id, replay: true, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Saved answer" } } })
  channel.deliver({ type: "replay.done", id: saved.id, requestId: retry.requestId })
  flush()
  expect(workspace.state.sessions[0]?.historyPending).toBeUndefined()
  expect(workspace.state.views[saved.id]?.items).toEqual([expect.objectContaining({ kind: "agent", at: 0, text: "Saved answer" })])
  expect(channel.sent.some((message) => message.type === "prompt")).toBe(false)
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

test("a rejected prompt is retained in the visible queue, without inventing a failed turn", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing")

  workspace.prompt("s1", { text: "first", attachments: [] })
  channel.deliver({ type: "error", id: "s1", operation: "prompt", requestId: channel.last("prompt").requestId, message: "invalid prompt content" })
  flush()

  expect(workspace.state.views["s1"]?.running).toBe(false)
  expect(workspace.state.views["s1"]?.items).toHaveLength(0)
  expect(workspace.state.views["s1"]?.actionError).toBe("invalid prompt content")
  expect(workspace.state.views["s1"]?.queue).toEqual([expect.objectContaining({ text: "first" })])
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

function attachReply(channel: FakeChannel, id: string, title: string, busy = false) {
  const request = channel.last("session.attach")
  channel.deliver({ type: "session", id, requestId: request.requestId, replay: true, session: meta(id, title), busy, configOptions: CONFIG })
  return request.requestId
}

test("switching back to a previously viewed task attaches again and replays its updated history", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  workspace.open("a")
  const first = attachReply(channel, "a", "A")
  channel.deliver({ type: "replay.done", id: "a", requestId: first })
  workspace.open("b")
  const second = attachReply(channel, "b", "B")
  channel.deliver({ type: "replay.done", id: "b", requestId: second })
  workspace.open("a")
  const third = attachReply(channel, "a", "A")
  channel.deliver({ type: "update", id: "a", replay: true, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Updated while away" } } })
  channel.deliver({ type: "replay.done", id: "a", requestId: third })
  flush()

  expect(channel.sent.filter((m) => m.type === "session.attach").map((m) => m.id)).toEqual(["a", "b", "a"])
  expect(third).not.toBe(first)
  expect(workspace.state.views.a?.items).toEqual([expect.objectContaining({ kind: "agent", text: "Updated while away" })])
  dispose()
})

test("another same-agent session reply cannot consume the pending new task or run its draft", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  workspace.open("old")
  const attachment = channel.last("session.attach")
  const onDispatched = vi.fn()
  workspace.start("loft", { text: "New draft", attachments: [] }, onDispatched)
  const creation = channel.last("session.new")
  channel.deliver({ type: "session", id: "old", session: meta("old", "Existing"), requestId: attachment.requestId, replay: true })
  channel.deliver({ type: "replay.done", id: "old", requestId: attachment.requestId })
  flush()

  expect(workspace.state.pendingNew?.requestId).toBe(creation.requestId)
  expect(channel.sent.filter((m) => m.type === "prompt")).toHaveLength(0)
  expect(onDispatched).not.toHaveBeenCalled()

  channel.deliver({ type: "error", operation: "session.new", agent: "loft", requestId: creation.requestId, message: "Agent is unavailable" })
  flush()
  expect(workspace.state.pendingNew).toBeNull()
  expect(workspace.state.newTaskError).toBe("Agent is unavailable")
  expect(onDispatched).not.toHaveBeenCalled()
  dispose()
})

test("a config rejection rolls back the selection without ending the running turn or consuming its next prompt", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing", true)
  workspace.configure("s1", "model", "deep")
  workspace.prompt("s1", { text: "Next step", attachments: [] })
  flush()
  expect(workspace.state.views.s1?.config[0]?.currentValue).toBe("deep")
  expect(workspace.state.views.s1?.queue).toHaveLength(1)

  const request = channel.last("config")
  channel.deliver({ type: "error", operation: "config", id: "s1", configId: "model", requestId: request.requestId, message: "Choose another model" })
  flush()

  expect(workspace.state.views.s1).toMatchObject({ running: true, actionError: "Choose another model", items: [], config: [{ currentValue: "balanced" }] })
  expect(workspace.state.views.s1?.queue).toHaveLength(1)
  expect(channel.sent.filter((m) => m.type === "prompt")).toHaveLength(0)

  channel.deliver({ type: "turn", id: "s1", status: "finished", stopReason: "end_turn", busy: false })
  flush()
  expect(channel.last("prompt")).toMatchObject({ id: "s1", content: [{ type: "text", text: "Next step" }] })
  dispose()
})

test("reconnect resynchronizes all task summaries and replays outcomes without sending an old queued prompt", async () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  workspace.open("s1")
  const attachment = attachReply(channel, "s1", "Pricing", true)
  channel.deliver({ type: "replay.done", id: "s1", requestId: attachment })
  channel.deliver({ type: "session.summary", id: "s2", summary: { ...meta("s2", "Report"), busy: true, pendingPermission: { requestId: "old" } } })
  workspace.prompt("s1", { text: "Queued before disconnect", attachments: [] })
  flush()
  expect(workspace.state.views.s1?.queue).toHaveLength(1)

  channel.setPhase("reconnecting")
  await Promise.resolve()
  expect(workspace.prompt("s1", { text: "Do not dispatch offline", attachments: [] })).toBe(false)
  channel.setPhase("live")
  await Promise.resolve()
  expect(channel.sent.at(-1)).toEqual({ type: "sessions.list" })
  channel.deliver({ type: "sessions", sessions: [{ ...meta("s1", "Pricing"), busy: false }, { ...meta("s2", "Report"), busy: false }] })
  const reattached = attachReply(channel, "s1", "Pricing")
  const history = (message: ServerMessage) => channel.deliver(message)
  history({ type: "turn", id: "s1", status: "started", replay: true, at: CREATED })
  history({ type: "update", id: "s1", replay: true, at: CREATED, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "First prompt" } } })
  history({ type: "turn", id: "s1", status: "finished", replay: true })
  history({ type: "turn", id: "s1", status: "started", replay: true })
  history({ type: "update", id: "s1", replay: true, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Second prompt" } } })
  history({ type: "turn", id: "s1", status: "error", error: "Provider unavailable", replay: true })
  history({ type: "turn", id: "s1", status: "cancelled", replay: true })
  channel.deliver({ type: "replay.done", id: "s1", requestId: reattached })
  flush()

  expect(workspace.state.views.s1?.items).toEqual([
    expect.objectContaining({ kind: "user", text: "First prompt", at: Date.parse(CREATED) }),
    expect.objectContaining({ kind: "user", text: "Second prompt" }),
    expect.objectContaining({ kind: "error", message: "Provider unavailable" }),
    expect.objectContaining({ kind: "stopped" }),
  ])
  expect(workspace.state.views.s1?.running).toBe(false)
  expect(workspace.state.views.s1?.queue).toHaveLength(1)
  expect(workspace.state.sessions.find((s) => s.id === "s2")).toMatchObject({ busy: false })
  expect(workspace.state.sessions.find((s) => s.id === "s2")?.pendingPermission).toBeUndefined()
  expect(channel.sent.filter((m) => m.type === "prompt")).toHaveLength(0)
  dispose()
})

test("a pending live permission can reopen an earlier replayed card and survive replay.done", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  channel.deliver({ type: "session", id: "s1", session: meta("s1", "Pricing"), replay: true })
  const prompt = { type: "permission", id: "s1", requestId: "p1", toolCall: { toolCallId: "t1" }, options: [] } as const
  channel.deliver({ ...prompt, replay: true })
  channel.deliver({ type: "turn", id: "s1", status: "finished", replay: true })
  flush()
  expect(pendingPermission(workspace.state.views.s1)).toBeNull()
  channel.deliver(prompt)
  channel.deliver({ type: "replay.done", id: "s1" })
  flush()
  expect(pendingPermission(workspace.state.views.s1)?.requestId).toBe("p1")
  expect(workspace.state.views.s1?.items).toHaveLength(1)
  channel.deliver({ type: "permission.resolved", id: "s1", requestId: "p1", outcome: { outcome: "cancelled" } })
  flush()
  expect(pendingPermission(workspace.state.views.s1)).toBeNull()
  dispose()
})

test("an approval resolved from another tab clears the old permission card and task attention", () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  startedSession(channel, "s1", "Pricing", true)
  channel.deliver({ type: "permission", id: "s1", requestId: "p1", toolCall: { toolCallId: "t1", title: "Save report" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }] })
  channel.deliver({ type: "permission.resolved", id: "s1", requestId: "p1", outcome: { outcome: "selected", optionId: "yes" }, summary: { ...meta("s1", "Pricing"), busy: true } })
  flush()

  expect(workspace.state.views.s1?.items[0]).toMatchObject({ kind: "permission", answer: "yes" })
  expect(workspace.state.sessions[0]?.pendingPermission).toBeUndefined()
  const session = workspace.state.sessions[0]
  if (!session) throw new Error("missing session")
  expect(statusOf(workspace.state, session)).toBe("working")
  dispose()
})

test("a lost vault unlock acknowledgement can retry from a fresh locked-vault status on reconnect", async () => {
  const channel = new FakeChannel()
  const keys = createMemoryVaultKeys()
  const key = await keys.claim("personal-vault")
  const { workspace, dispose } = createRoot((release) => ({ workspace: createWorkspace(channel, keys), dispose: release }))
  const agent = { name: "codex", label: "Codex", signIn: "user", vaultId: "personal-vault", vault: "locked" } as const
  channel.deliver({ type: "agents", agents: [agent] })
  await vi.waitFor(() => expect(channel.last("vault.unlock")).toMatchObject({ agent: "codex", key }))
  channel.setPhase("reconnecting")
  await Promise.resolve()
  channel.setPhase("live")
  await Promise.resolve()
  channel.deliver({ type: "agents", agents: [agent] })
  await vi.waitFor(() => expect(channel.sent.filter((m) => m.type === "vault.unlock")).toHaveLength(2))

  channel.deliver({ type: "vault", agent: "codex", ok: true })
  channel.deliver({ type: "agents", agents: [{ ...agent, vault: "open" }] })
  flush()
  expect(workspace.state.vaults.codex).toEqual({ busy: false, lost: false })
  dispose()
})

test("a sign-in awaiting an accepted device-code link resumes its busy state after reconnect", async () => {
  const channel = new FakeChannel()
  const { workspace, dispose } = mount(channel)
  const prompt = { type: "elicitation", agent: "codex", requestId: "sign-in-1", message: "Open sign-in", url: "https://example.test/sign-in" } as const
  channel.deliver(prompt)
  workspace.answerSignIn(prompt.requestId, "accept")
  flush()
  expect(workspace.state.signInPrompts[0]?.accepted).toBe(true)

  channel.setPhase("reconnecting")
  await Promise.resolve()
  flush()
  expect(workspace.state.signInPrompts).toHaveLength(0)
  expect(workspace.state.signIn.codex?.busy).toBe(false)

  channel.setPhase("live")
  await Promise.resolve()
  channel.deliver({ ...prompt, accepted: true })
  flush()
  expect(workspace.state.signInPrompts[0]?.accepted).toBe(true)
  expect(workspace.state.signIn.codex).toEqual({ busy: true, error: null })
  channel.deliver({ type: "authenticated", agent: "codex", methodId: "device-code", ok: true })
  flush()
  expect(workspace.state.signInPrompts).toHaveLength(0)
  expect(workspace.state.signIn.codex).toEqual({ busy: false, error: null })
  dispose()
})
