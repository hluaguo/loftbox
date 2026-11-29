import type { AvailableCommand, ContentBlock, PermissionOption, PlanEntry, SessionConfigOption, SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk"
import type { AcpChannel, AgentInfo, ClientMessage, ConnectionPhase, ServerMessage, SessionSummary } from "@loftbox/shared/api"
import type { FakeDesktop } from "./fake-desktop.ts"
import type { MemoryFs } from "./memory-fs.ts"

const AGENTS: readonly AgentInfo[] = [
  { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true },
  { name: "claude", label: "Claude Code", default: false, signIn: "gateway", ready: true, connected: false },
  { name: "codex", label: "Codex", default: false, signIn: "gateway", ready: true, connected: false },
]

const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always allow in this task", kind: "allow_always" },
  { optionId: "reject", name: "Don't allow", kind: "reject_once" },
]

function configFor(model = "balanced", mode = "ask"): SessionConfigOption[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: model,
      options: [
        { value: "balanced", name: "Balanced", description: "Good for most work" },
        { value: "deep", name: "Deep thinking", description: "Slower, for hard problems" },
        { value: "fast", name: "Fast", description: "Quick answers and small edits" },
      ],
    },
    {
      id: "mode",
      name: "Approval",
      category: "mode",
      type: "select",
      currentValue: mode,
      options: [
        { value: "ask", name: "Ask first" },
        { value: "auto", name: "Automatic" },
      ],
    },
  ]
}

type ScriptedSession = {
  summary: SessionSummary
  log: ServerMessage[]
  config: SessionConfigOption[]
  turn: AbortController | null
  permission: { message: Extract<ServerMessage, { type: "permission" }>; resolve: (optionId: string) => void } | null
  question: string | null
  alwaysAllow: boolean
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

function text(sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk", value: string): SessionUpdate {
  return { sessionUpdate, content: { type: "text", text: value } }
}

function historyFor(id: string): ServerMessage[] {
  const u = (update: SessionUpdate): ServerMessage => ({ type: "update", id, update })
  if (id === "s-sales") {
    return [
      u(text("user_message_chunk", "Summarize Q3 sales from sales-q3.csv and save it as a short report.")),
      u({ sessionUpdate: "tool_call", toolCallId: "h1", title: "Reading sales-q3.csv", kind: "read", status: "completed", locations: [{ path: "sales-q3.csv" }] }),
      u({ sessionUpdate: "tool_call", toolCallId: "h2", title: "Calculating totals by region", kind: "execute", status: "completed" }),
      u({
        sessionUpdate: "tool_call",
        toolCallId: "h3",
        title: "Saving q3-sales-summary.md",
        kind: "edit",
        status: "completed",
        locations: [{ path: "q3-sales-summary.md" }],
        content: [{ type: "diff", path: "q3-sales-summary.md", oldText: null, newText: "# Q3 sales summary\n\nRevenue grew 6.4% quarter over quarter, led by the South region.\n" }],
      }),
      u(text("agent_message_chunk", "Here's the Q3 picture:\n\n- **Total revenue:** $627,300, up 6.4% on Q2\n- **South** grew fastest at 10.6%\n- **North** is still the largest region at 59% of revenue\n\nI saved this as `q3-sales-summary.md` in your files.")),
      { type: "turn", id, status: "finished", stopReason: "end_turn" },
    ]
  }
  return [
    u(text("user_message_chunk", "Find current pricing for the companies in competitors.txt.")),
    u({ sessionUpdate: "tool_call", toolCallId: "h4", title: "Reading competitors.txt", kind: "read", status: "completed" }),
    u({ sessionUpdate: "tool_call", toolCallId: "h5", title: "Visiting northwind.example/pricing", kind: "fetch", status: "completed" }),
    u({ sessionUpdate: "tool_call", toolCallId: "h6", title: "Visiting contoso.example/plans", kind: "fetch", status: "completed" }),
    u(text("agent_message_chunk", "Northwind starts at $12 per seat per month and Contoso at $15. Fabrikam doesn't publish prices; their site asks you to contact sales.")),
    { type: "turn", id, status: "finished", stopReason: "end_turn" },
  ]
}

function chartPage(title: string): string {
  const rows = [
    ["North", 372500],
    ["South", 254800],
    ["West", 198200],
  ] as const
  const max = Math.max(...rows.map(([, v]) => v))
  const bars = rows
    .map(([name, value], i) => {
      const width = Math.round((value / max) * 320)
      const y = 40 + i * 44
      return `<text x="0" y="${y + 18}">${name}</text><rect x="70" y="${y}" width="${width}" height="26" rx="4" fill="currentColor" opacity="${0.9 - i * 0.2}"/><text x="${78 + width}" y="${y + 18}">$${(value / 1000).toFixed(0)}k</text>`
    })
    .join("")
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${title}</title><style>body{font:14px system-ui;margin:24px;color:CanvasText;background:Canvas}h1{font-size:18px}svg{color:LinkText}text{fill:CanvasText}</style></head>\n<body><h1>${title}</h1><p>Revenue by region, Q3</p><svg width="460" height="180" role="img" aria-label="Revenue by region">${bars}</svg></body></html>\n`
}

const PRICING: Record<string, readonly (readonly [string, string, string])[]> = {
  Northwind: [
    ["Starter", "$12 per seat / month", "5 projects, 1 GB storage"],
    ["Team", "$24 per seat / month", "Unlimited projects, shared templates"],
    ["Business", "$48 per seat / month", "SSO, audit log, priority support"],
  ],
  Contoso: [
    ["Essentials", "$15 per seat / month", "3 projects, community support"],
    ["Business", "$32 per seat / month", "Unlimited projects, reporting"],
    ["Enterprise", "Custom", "Annual contract, dedicated manager"],
  ],
  Fabrikam: [
    ["Standard", "$19 per seat / month", "Unlimited projects, 5 GB storage"],
    ["Premium", "$38 per seat / month", "Advanced permissions, SSO"],
  ],
}

const COMPANIES = ["Northwind", "Contoso", "Fabrikam"] as const

function companyIn(answer: string): string {
  return COMPANIES.find((name) => answer.toLowerCase().includes(name.toLowerCase())) ?? "Northwind"
}

function pricingSummary(company: string): string {
  const rows = PRICING[company] ?? PRICING.Northwind ?? []
  return rows.map((row) => `- **${row[0]}** — ${row[1]} · ${row[2]}`).join("\n")
}

const QUESTION_CARD = {
  kind: "question",
  data: {
    id: "q-company",
    header: "Company",
    questions: [
      {
        id: "company",
        prompt: "Which company's pricing should I check?",
        options: [
          { label: "Northwind", description: "Starter and team plans", recommended: true },
          { label: "Contoso", description: "Business and enterprise tiers" },
          { label: "Fabrikam", description: "Public plan overview" },
        ],
        allowFreeText: true,
      },
    ],
  },
} as const

function titleFrom(prompt: string): string {
  const clean = prompt.replace(/\s+/g, " ").trim()
  return clean.length > 48 ? `${clean.slice(0, 45).trimEnd()}…` : clean || "New task"
}

class Cancelled extends Error {}

export type ScriptedChannelOptions = {
  readonly delayScale?: number
  readonly desktop?: FakeDesktop
}

const SKILLS: readonly AvailableCommand[] = [
  { name: "weekly-update", description: "Turn this week's notes and files into a one-page update", input: { hint: "what the update is about" } },
  { name: "meeting-notes", description: "Clean up rough notes into decisions, owners and dates", input: { hint: "paste or attach the notes" } },
  { name: "competitor-check", description: "Compare prices and plans on competitors' websites", input: { hint: "which competitors" } },
  { name: "brand-voice", description: "Rewrite text in the company's tone of voice", input: { hint: "the text to rewrite" }, _meta: { "loftbox/source": "admin" } },
]

function commands(id: string): ServerMessage {
  return { type: "update", id, update: { sessionUpdate: "available_commands_update", availableCommands: [...SKILLS] } }
}

export type ScriptedChannel = AcpChannel & { setPhase: (phase: ConnectionPhase) => void }

export function createScriptedChannel(fs: MemoryFs, options?: ScriptedChannelOptions): ScriptedChannel {
  const delayScale = options?.delayScale ?? 1
  const listeners = new Set<(message: ServerMessage) => void>()
  const phaseListeners = new Set<(phase: ConnectionPhase) => void>()
  const sessions = new Map<string, ScriptedSession>()
  let seq = 0
  let attachedId: string | null = null
  let phase: ConnectionPhase = "live"
  let generation = 0

  const seed = (summary: SessionSummary) => {
    sessions.set(summary.id, { summary, log: historyFor(summary.id), config: configFor(), turn: null, permission: null, question: null, alwaysAllow: false })
  }
  seed({ id: "s-sales", agent: "loft", title: "Q3 sales summary", created: hoursAgo(25), updated: hoursAgo(25), busy: false })
  seed({ id: "s-pricing", agent: "loft", title: "Competitor pricing", created: hoursAgo(49), updated: hoursAgo(48), busy: false })

  const emit = (message: ServerMessage) => {
    if (phase !== "live") return
    const emittedIn = generation
    queueMicrotask(() => {
      if (phase !== "live" || emittedIn !== generation) return
      for (const listener of listeners) listener(message)
    })
  }

  const record = (session: ScriptedSession, message: ServerMessage) => {
    if (message.type === "update") {
      const frame = { ...message, at: new Date().toISOString() }
      session.log.push(frame)
      if (attachedId === session.summary.id) emit(frame)
    } else if (message.type === "turn") {
      touch(session, { busy: message.status === "started", pendingPermission: undefined })
      const frame = { ...message, at: new Date().toISOString() }
      session.log.push(frame)
      emit({ ...frame, summary: session.summary })
    }
  }

  const sessionMessage = (session: ScriptedSession, requestId?: string, replay?: boolean): ServerMessage => {
    const summary = session.summary
    return {
      type: "session",
      id: summary.id,
      session: { id: summary.id, agent: summary.agent, agentSessionId: summary.id, title: summary.title, created: summary.created, updated: summary.updated },
      configOptions: session.config,
      busy: session.turn !== null,
      pendingPermission: summary.pendingPermission,
      requestId,
      replay,
    }
  }

  const publishSessions = () => {
    emit({
      type: "sessions",
      sessions: [...sessions.values()].map((s) => s.summary).toSorted((a, b) => b.updated.localeCompare(a.updated)),
    })
  }

  const touch = (session: ScriptedSession, patch: Partial<SessionSummary>) => {
    session.summary = { ...session.summary, ...patch, updated: new Date().toISOString() }
  }

  const runTurn = async (session: ScriptedSession, blocks: readonly ContentBlock[], requestId?: string) => {
    const prompt = blocks.map((block) => (block.type === "text" ? block.text : "")).join("")
    const id = session.summary.id
    const signal = new AbortController()
    session.turn = signal
    const wait = (ms: number) => {
      if (signal.signal.aborted) return Promise.reject(new Cancelled())
      const scaled = ms * delayScale
      if (scaled <= 0) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, scaled)
        signal.signal.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(new Cancelled())
        })
      })
    }
    const send = (update: SessionUpdate) => record(session, { type: "update", id, update })
    const stream = async (kind: "agent_message_chunk" | "agent_thought_chunk", value: string) => {
      for (const word of value.split(/(?<=\s)/)) {
        send(text(kind, word))
        await wait(18 + Math.random() * 30)
      }
    }
    const plan = (statuses: readonly PlanEntry["status"][]) =>
      send({
        sessionUpdate: "plan",
        entries: ["Look through your files", "Check the web for context", "Write the summary", "Save it to your files"].map((content, i) => ({
          content,
          priority: "medium",
          status: statuses[i] ?? "pending",
        })),
      })
    const until = (ready: () => boolean | Promise<boolean>, subscribe: (listener: () => void) => () => void) =>
      new Promise<void>((resolve, reject) => {
        let stop: (() => unknown) | null = null
        const check = () => {
          void Promise.resolve(ready()).then((ok) => {
            if (ok) {
              stop?.()
              resolve()
            }
            return ok
          })
        }
        stop = subscribe(check)
        signal.signal.addEventListener("abort", () => {
          stop?.()
          reject(new Cancelled())
        })
        check()
      })
    const desktop = options?.desktop
    const specialTurn = async (): Promise<boolean> => {
      if (session.question === null && /\bask me which\b|\bask me first\b/i.test(prompt)) {
        await stream("agent_thought_chunk", "I need to know which company before I open anything. ")
        const cardId = `t${++seq}`
        send({
          sessionUpdate: "tool_call",
          toolCallId: cardId,
          title: "Choosing a company",
          kind: "other",
          status: "pending",
          _meta: { "loftbox/card": QUESTION_CARD },
        })
        session.question = cardId
        return true
      }
      if (session.question !== null) {
        const cardId = session.question
        session.question = null
        const company = companyIn(prompt)
        send({ sessionUpdate: "tool_call_update", toolCallId: cardId, status: "completed", title: `Checking ${company}` })
        const visitId = `t${++seq}`
        send({
          sessionUpdate: "tool_call",
          toolCallId: visitId,
          title: `Visiting ${company.toLowerCase()}.example/pricing`,
          kind: "fetch",
          status: "in_progress",
        })
        await wait(700)
        send({ sessionUpdate: "tool_call_update", toolCallId: visitId, status: "completed", title: `Read ${company.toLowerCase()}.example/pricing` })
        await stream(
          "agent_message_chunk",
          `Here's how ${company} prices their plans:\n\n${pricingSummary(company)}\n\nEvery plan is billed per seat, and the annual option takes about two months off the list price.`,
        )
        return true
      }
      if (/\b(sign|log) ?in\b|\blogin\b/i.test(prompt) && desktop) {
        await stream("agent_thought_chunk", "The supplier portal asks for a password, and that should come from you, not me. ")
        send({ sessionUpdate: "tool_call", toolCallId: `t${++seq}`, title: "Opening portal.example.com in the browser", kind: "fetch", status: "completed" })
        const cardId = `t${++seq}`
        send({
          sessionUpdate: "tool_call",
          toolCallId: cardId,
          title: "Hand the desktop to you",
          kind: "other",
          status: "pending",
          _meta: { "loftbox/card": { kind: "handoff", reason: "The supplier portal is open and needs you to sign in with your own password." } },
        })
        await until(() => desktop.control(), (listener) => desktop.onControl(listener))
        send({ sessionUpdate: "tool_call_update", toolCallId: cardId, status: "in_progress" })
        await until(() => !desktop.control(), (listener) => desktop.onControl(listener))
        send({ sessionUpdate: "tool_call_update", toolCallId: cardId, status: "completed" })
        const invoice = "invoice-2026-11.csv"
        send({ sessionUpdate: "tool_call", toolCallId: `t${++seq}`, title: `Saving ${invoice}`, kind: "edit", status: "in_progress", locations: [{ path: invoice }] })
        const saveId = `t${seq}`
        await wait(700)
        fs.put(invoice, "item,qty,amount\nPaper A4,40,212.00\nToner,6,534.00\nShipping,1,18.50\n")
        send({ sessionUpdate: "tool_call_update", toolCallId: saveId, status: "completed" })
        await stream("agent_message_chunk", `Thanks, you're signed in. I downloaded November's invoice (**$764.50**) and saved it as \`${invoice}\`.`)
        return true
      }
      if (/\b(web search|search the web|google)\b/i.test(prompt)) {
        await stream("agent_thought_chunk", "I'll use the provider's web search for this. ")
        throw new Error("400 refused_field: web_search is not allowed through the Loftbox gateway")
      }
      if (/\bkeep working\b/i.test(prompt)) {
        await until(
          () => false,
          () => () => undefined,
        )
        return true
      }
      return false
    }
    const limited = /\bweekly limit\b/i.test(prompt)
      ? "429 rate limit reached · Weekly limit reached · resets Monday 09:00"
      : /\blimit\b/i.test(prompt)
        ? "429 Too Many Requests"
        : null
    const visual = /\b(chart|graph|page|dashboard)\b/i.test(prompt)
    const outputName = `${titleFrom(prompt).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "notes"}.${visual ? "html" : "md"}`

    record(session, { type: "turn", id, status: "started", busy: true, requestId })
    for (const block of blocks) send({ sessionUpdate: "user_message_chunk", content: block })
    try {
      await wait(500)
      if (limited) {
        record(session, { type: "turn", id, status: "error", error: limited, busy: false })
        return
      }
      if (await specialTurn()) {
        record(session, { type: "turn", id, status: "finished", stopReason: "end_turn", busy: false })
        return
      }
      await stream("agent_thought_chunk", "Let me see what's already in the workspace before I start, then check the web for anything missing. ")
      plan(["in_progress"])
      send({ sessionUpdate: "tool_call", toolCallId: `t${++seq}`, title: "Looking through your files", kind: "search", status: "in_progress" })
      const searchId = `t${seq}`
      await wait(900)
      send({
        sessionUpdate: "tool_call_update",
        toolCallId: searchId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: fs.list().map((f) => f.path).join("\n") } }],
      })
      plan(["completed", "in_progress"])
      send({ sessionUpdate: "tool_call", toolCallId: `t${++seq}`, title: "Opening northwind.example in the browser", kind: "fetch", status: "in_progress" })
      const browseId = `t${seq}`
      await wait(1600)
      send({ sessionUpdate: "tool_call_update", toolCallId: browseId, status: "completed", title: "Read northwind.example/pricing" })
      plan(["completed", "completed", "in_progress"])
      await stream("agent_thought_chunk", "I have enough to write this up. ")
      await wait(400)
      plan(["completed", "completed", "completed", "in_progress"])

      const newText = visual ? chartPage(titleFrom(prompt)) : `# ${titleFrom(prompt)}\n\n- Revenue grew 6.4% in Q3, led by the South region.\n- Northwind's entry plan is $12 per seat.\n- Next step: confirm Fabrikam pricing with their sales team.\n`
      const diff: ToolCallContent = { type: "diff", path: outputName, oldText: null, newText }
      send({ sessionUpdate: "tool_call", toolCallId: `t${++seq}`, title: `Saving ${outputName}`, kind: "edit", status: "pending", locations: [{ path: outputName }], content: [diff] })
      const editId = `t${seq}`
      const askFirst = session.config.find((o) => o.id === "mode")?.currentValue !== "auto" && !session.alwaysAllow
      const decision = askFirst
        ? await new Promise<string>((resolve, reject) => {
            const permissionId = `p${++seq}`
            const message: Extract<ServerMessage, { type: "permission" }> = {
              type: "permission",
              id,
              requestId: permissionId,
              toolCall: { toolCallId: editId, title: `Save ${outputName} to your files`, kind: "edit", content: [diff], locations: [{ path: outputName }] },
              options: PERMISSION_OPTIONS,
            }
            session.permission = { message, resolve }
            session.log.push(message)
            touch(session, { pendingPermission: { requestId: permissionId, title: message.toolCall.title ?? undefined } })
            signal.signal.addEventListener("abort", () => reject(new Cancelled()))
            if (attachedId === id) emit(message)
            else emit({ type: "session.summary", id, summary: session.summary })
          })
        : "allow"
      session.permission = null
      if (decision === "always") session.alwaysAllow = true
      if (decision === "reject") {
        send({ sessionUpdate: "tool_call_update", toolCallId: editId, status: "failed" })
        plan(["completed", "completed", "completed", "pending"])
        await stream("agent_message_chunk", "No problem, I didn't save anything. Here's what I found:\n\n- Revenue grew **6.4%** in Q3, led by the South region\n- Northwind's entry plan is **$12 per seat**\n\nTell me if you'd like it saved somewhere else.")
      } else {
        send({ sessionUpdate: "tool_call_update", toolCallId: editId, status: "in_progress" })
        await wait(500)
        fs.put(outputName, newText)
        send({ sessionUpdate: "tool_call_update", toolCallId: editId, status: "completed" })
        plan(["completed", "completed", "completed", "completed"])
        await stream(
          "agent_message_chunk",
          `Done. Here's the short version:\n\n- Revenue grew **6.4%** in Q3, led by the South region\n- Northwind's entry plan is **$12 per seat**\n- Fabrikam doesn't publish prices, so that needs a call\n\nI saved the full write-up as \`${outputName}\` in your files.`,
        )
      }
      send({ sessionUpdate: "usage_update", used: 18_400, size: 200_000, cost: { amount: 0.04, currency: "USD" } })
      record(session, { type: "turn", id, status: "finished", stopReason: "end_turn", busy: false })
    } catch (error) {
      const pending = session.permission
      session.permission = null
      if (pending) {
        touch(session, { pendingPermission: undefined })
        const resolution = { type: "permission.resolved", id, requestId: pending.message.requestId, outcome: { outcome: "cancelled" } } as const
        session.log.push(resolution)
        emit({ ...resolution, summary: session.summary })
      }
      if (error instanceof Cancelled) record(session, { type: "turn", id, status: "cancelled", stopReason: "cancelled", busy: false })
      else record(session, { type: "turn", id, status: "error", error: error instanceof Error ? error.message : String(error), busy: false })
    } finally {
      session.turn = null
      touch(session, { busy: false })
    }
  }

  const handle = (message: ClientMessage) => {
    switch (message.type) {
      case "sessions.list": {
        emit({ type: "agents", defaultAgent: "loft", agents: AGENTS })
        publishSessions()
        const latest = [...sessions.values()].find((s) => s.summary.agent === "loft")
        if (latest) emit(commands(latest.summary.id))
        return
      }
      case "session.new": {
        const now = new Date().toISOString()
        const id = `s-${Date.now().toString(36)}-${++seq}`
        const title = message.title?.trim() ? message.title : "New task"
        const session: ScriptedSession = {
          summary: { id, agent: message.agent, title, created: now, updated: now, busy: false },
          log: [],
          config: configFor(),
          turn: null,
          permission: null,
          question: null,
          alwaysAllow: false,
        }
        sessions.set(id, session)
        attachedId = id
        emit(sessionMessage(session, message.requestId))
        emit(commands(id))
        return
      }
      case "session.attach": {
        const session = sessions.get(message.id)
        if (!session) {
          emit({ type: "error", id: message.id, operation: "session.attach", requestId: message.requestId, message: "This task no longer exists." })
          return
        }
        attachedId = message.id
        emit(sessionMessage(session, message.requestId, true))
        emit(commands(message.id))
        for (const entry of session.log) if (entry.type === "update" || entry.type === "turn" || entry.type === "permission" || entry.type === "permission.resolved") emit({ ...entry, replay: true })
        if (session.permission) emit(session.permission.message)
        emit({ type: "replay.done", id: message.id, requestId: message.requestId })
        return
      }
      case "prompt": {
        const session = sessions.get(message.id)
        if (!session) return
        if (!session.turn) void runTurn(session, message.content, message.requestId)
        else emit({ type: "error", id: message.id, requestId: message.requestId, operation: "prompt", message: "The task is already running." })
        return
      }
      case "cancel":
        sessions.get(message.id)?.turn?.abort()
        return
      case "permission": {
        const session = sessions.get(message.id)
        if (session?.permission?.message.requestId === message.requestId) {
          const pending = session.permission
          session.permission = null
          touch(session, { pendingPermission: undefined })
          const resolution = {
            type: "permission.resolved",
            id: message.id,
            requestId: message.requestId,
            outcome: { outcome: "selected", optionId: message.optionId },
          } as const
          session.log.push(resolution)
          emit({ ...resolution, summary: session.summary })
          pending.resolve(message.optionId)
        }
        return
      }
      case "config": {
        const session = sessions.get(message.id)
        if (!session) return
        session.config = session.config.map((option) =>
          option.id === message.configId && option.type === "select" ? { ...option, currentValue: message.value } : option,
        )
        emit({ type: "config.result", id: message.id, requestId: message.requestId, configId: message.configId, configOptions: session.config })
        return
      }
    }
  }

  return {
    send(message) {
      if (phase !== "live") return false
      handle(message)
      return true
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onPhase(listener) {
      phaseListeners.add(listener)
      listener(phase)
      return () => {
        phaseListeners.delete(listener)
      }
    },
    setPhase(next) {
      if (next !== phase) {
        phase = next
        generation += 1
        if (phase !== "live") attachedId = null
      }
      for (const listener of phaseListeners) listener(next)
    },
    reconnect() {
      return undefined
    },
    close() {
      for (const session of sessions.values()) session.turn?.abort()
      listeners.clear()
    },
  }
}
