import type {
  AvailableCommand,
  ContentBlock,
  PermissionOption,
  PlanEntry,
  SessionConfigOption,
  SessionUpdate,
  ToolCall,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk"
import type { AcpChannel, AgentInfo, ConnectionPhase, ElicitationAction, PendingPermission, ServerMessage, SessionSummary, VaultKeys } from "@loftbox/shared/api"
import { createVaultKeys } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { createStore } from "solid-js"
import { admitUnread, type TaskStatus } from "./attention.ts"

export type TurnEnd = "finished" | "cancelled" | "error"

export type ToolCallState = ToolCall

export type TimelineItem =
  | { readonly kind: "user"; readonly key: string; readonly at: number; text: string; attachments: string[] }
  | { readonly kind: "agent"; readonly key: string; readonly at: number; text: string }
  | { readonly kind: "thought"; readonly key: string; readonly at: number; text: string }
  | { readonly kind: "tool"; readonly key: string; readonly at: number; doneAt: number | null; call: ToolCallState }
  | {
      readonly kind: "permission"
      readonly key: string
      readonly at: number
      readonly requestId: string
      readonly toolCall: ToolCallUpdate
      readonly options: readonly PermissionOption[]
      answer: string | null
      closed: "allowed" | "declined" | "unanswered" | null
    }
  | { readonly kind: "error"; readonly key: string; readonly at: number; readonly message: string }
  | { readonly kind: "limit"; readonly key: string; readonly at: number; readonly line: string; readonly details: string }
  | { readonly kind: "stopped"; readonly key: string; readonly at: number }

export type SessionUsage = {
  readonly used: number
  readonly size: number
  readonly cost?: { readonly amount: number; readonly currency: string }
}

export type Prompt = {
  readonly text: string
  readonly attachments: readonly string[]
}

export type QueuedPrompt = Prompt & { readonly key: string }

export type SessionView = {
  items: TimelineItem[]
  plan: PlanEntry[] | null
  planExpired: boolean
  config: SessionConfigOption[]
  usage: SessionUsage | null
  running: boolean
  queue: QueuedPrompt[]
  commands: AvailableCommand[]
  outcomeUnknown: UnknownOutcome | null
}

export type UnknownOutcome = { readonly reconnected: boolean }

export type SignInPrompt = {
  readonly agent: string
  readonly requestId: string
  readonly message: string
  readonly url: string
  accepted: boolean
}

export type SignInState = { busy: boolean; error: string | null }

export type VaultView = { busy: boolean; lost: boolean; resetting?: boolean }

export type WorkspaceState = {
  agents: AgentInfo[]
  signInPrompts: SignInPrompt[]
  signIn: Record<string, SignInState>
  vaults: Record<string, VaultView>
  sessions: SessionSummary[]
  sessionsLoaded: boolean
  views: Record<string, SessionView>
  unread: Record<string, boolean>
  settled: Record<string, boolean>
  commands: Record<string, AvailableCommand[]>
  activeId: string | null
  phase: ConnectionPhase
  pendingNew: { readonly agent: string; readonly prompt: Prompt | null } | null
}

export type Attention = "needs-you" | "working" | "unread" | null

export const WORKSPACE_ROOT = "/var/lib/loft/workspace"

export const SETTLED_KEY = "loftbox:settled:v1"

export function readSettled(): Record<string, boolean> {
  if (typeof localStorage === "undefined") return {}
  let raw: string | null = null
  try {
    raw = localStorage.getItem(SETTLED_KEY)
  } catch (error) {
    void error
    return {}
  }
  if (raw === null) return {}
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    void error
    return {}
  }
  if (typeof parsed !== "object" || parsed === null) return {}
  const out: Record<string, boolean> = {}
  for (const [id, value] of Object.entries(parsed)) if (value === true) out[id] = true
  return out
}

export function plainSettled(ids: Readonly<Record<string, boolean>>): Record<string, boolean> {
  const plain: Record<string, boolean> = {}
  for (const [id, value] of Object.entries(ids)) if (value) plain[id] = true
  return plain
}

export function writeSettled(ids: Record<string, boolean>): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(SETTLED_KEY, JSON.stringify(plainSettled(ids)))
  } catch (error) {
    void error
  }
}

function cardKind(call: ToolCallState): string | null {
  const card = call["_meta"]?.["loftbox/card"]
  if (typeof card !== "object" || card === null) return null
  const kind = Reflect.get(card, "kind")
  return typeof kind === "string" ? kind : null
}

function pendingCard(view: SessionView | undefined, kind: string): boolean {
  return Boolean(
    view?.running &&
      view.items.some(
        (item) => item.kind === "tool" && cardKind(item.call) === kind && (item.call.status === "pending" || item.call.status === "in_progress"),
      ),
  )
}

export function emptyView(): SessionView {
  return { items: [], plan: null, planExpired: false, config: [], usage: null, running: false, queue: [], commands: [], outcomeUnknown: null }
}

let keySeq = 0
function nextKey(prefix: string): string {
  keySeq += 1
  return `${prefix}-${keySeq}`
}

function attachmentOf(block: ContentBlock): string | null {
  if (block.type !== "resource_link") return null
  const prefix = `file://${WORKSPACE_ROOT}/`
  return block.uri.startsWith(prefix) ? decodeURIComponent(block.uri.slice(prefix.length)) : block.name
}

export function contentOf(prompt: Prompt): ContentBlock[] {
  return [
    { type: "text", text: prompt.text },
    ...prompt.attachments.map(
      (path): ContentBlock => ({ type: "resource_link", name: path, uri: `file://${WORKSPACE_ROOT}/${encodeURI(path)}` }),
    ),
  ]
}

export function titleOf(prompt: Prompt): string {
  const clean = prompt.text.replace(/\s+/g, " ").trim()
  const fallback = prompt.attachments[0]
  const title = clean.length > 0 ? clean : (fallback ?? "New task")
  return title.length > 60 ? `${title.slice(0, 57).trimEnd()}…` : title
}

function setBusy(sessions: SessionSummary[], id: string, busy: boolean) {
  const index = sessions.findIndex((session) => session.id === id)
  const current = sessions[index]
  if (index >= 0 && current) sessions[index] = { ...current, busy }
}

function markPending(sessions: SessionSummary[], id: string, pending: PendingPermission): void {
  const index = sessions.findIndex((session) => session.id === id)
  const current = sessions[index]
  if (index >= 0 && current) sessions[index] = { ...current, pendingPermission: pending }
}

function clearPending(sessions: SessionSummary[], id: string, requestId?: string): void {
  const index = sessions.findIndex((session) => session.id === id)
  const current = sessions[index]
  if (!current?.pendingPermission) return
  if (requestId !== undefined && current.pendingPermission.requestId !== requestId) return
  sessions[index] = { ...current, pendingPermission: undefined }
}

function appendChunk(view: SessionView, kind: "user" | "agent" | "thought", block: ContentBlock) {
  const last = view.items.at(-1)
  const attachment = kind === "user" ? attachmentOf(block) : null
  const text = block.type === "text" ? block.text : ""
  if (last && last.kind === kind) {
    last.text += text
    if (attachment && last.kind === "user" && !last.attachments.includes(attachment)) last.attachments.push(attachment)
    return
  }
  const at = Date.now()
  if (kind === "user") view.items.push({ kind, key: nextKey(kind), at, text, attachments: attachment ? [attachment] : [] })
  else view.items.push({ kind, key: nextKey(kind), at, text })
}

function present<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

function settled(status: ToolCallState["status"]): boolean {
  return status === "completed" || status === "failed"
}

function mergeToolCall(target: Extract<TimelineItem, { kind: "tool" }>, update: ToolCallUpdate) {
  const call = target.call
  if (present(update.title)) call.title = update.title
  if (present(update.kind)) call.kind = update.kind
  if (present(update.status)) call.status = update.status
  if (present(update.content)) call.content = update.content
  if (present(update.locations)) call.locations = update.locations
  if (update.rawOutput !== undefined) call.rawOutput = update.rawOutput
  if (settled(call.status) && target.doneAt === null) target.doneAt = Date.now()
}

export function applyUpdate(view: SessionView, update: SessionUpdate) {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      appendChunk(view, "user", update.content)
      return
    case "agent_message_chunk":
      appendChunk(view, "agent", update.content)
      return
    case "agent_thought_chunk":
      appendChunk(view, "thought", update.content)
      return
    case "tool_call": {
      const existing = view.items.find((item) => item.kind === "tool" && item.call.toolCallId === update.toolCallId)
      if (existing && existing.kind === "tool") mergeToolCall(existing, update)
      else {
        const at = Date.now()
        view.items.push({ kind: "tool", key: nextKey("tool"), at, doneAt: settled(update.status) ? at : null, call: { ...update } })
      }
      return
    }
    case "tool_call_update": {
      const existing = view.items.find((item) => item.kind === "tool" && item.call.toolCallId === update.toolCallId)
      if (existing && existing.kind === "tool") mergeToolCall(existing, update)
      return
    }
    case "plan":
      view.plan = update.entries.map((entry) => ({ ...entry }))
      view.planExpired = false
      return
    case "plan_removed":
      view.plan = null
      view.planExpired = false
      return
    case "config_option_update":
      view.config = update.configOptions.map((option) => ({ ...option }))
      return
    case "available_commands_update":
      view.commands = update.availableCommands.map((command) => ({ ...command }))
      return
    case "usage_update":
      view.usage = {
        used: update.used,
        size: update.size,
        cost: update.cost ? { amount: update.cost.amount, currency: update.cost.currency } : undefined,
      }
      return
    default:
      return
  }
}

export function endTurn(view: SessionView, status: TurnEnd): void {
  view.running = false
  closePermissions(view)
  if (view.plan !== null && view.plan.some((entry) => entry.status !== "completed")) view.planExpired = true
  if (status === "cancelled") view.items.push({ kind: "stopped", key: nextKey("stopped"), at: Date.now() })
}

function closePermissions(view: SessionView) {
  for (const item of view.items) {
    if (item.kind !== "permission" || item.answer !== null || item.closed !== null) continue
    const tool = view.items.find((t) => t.kind === "tool" && t.call.toolCallId === item.toolCall.toolCallId)
    const status = tool && tool.kind === "tool" ? tool.call.status : null
    item.closed = status === "completed" ? "allowed" : status === "failed" ? "declined" : "unanswered"
  }
}

export type ChangedInReply = {
  readonly files: readonly string[]
  readonly partial: boolean
}

export function changedInReply(items: readonly TimelineItem[]): ChangedInReply {
  const files: string[] = []
  let partial = false
  for (const item of items) {
    if (item.kind !== "tool" || item.call.status !== "completed") continue
    const kind = item.call.kind
    if (kind === "execute") partial = true
    if (kind !== "edit" && kind !== "move") continue
    const declared = item.call.locations ?? []
    if (declared.length === 0) partial = true
    for (const location of declared) if (!files.includes(location.path)) files.push(location.path)
  }
  return { files, partial }
}

export function pendingPermission(view: SessionView | undefined): Extract<TimelineItem, { kind: "permission" }> | null {
  const found = view?.items.findLast((item) => item.kind === "permission" && item.answer === null && item.closed === null)
  return found && found.kind === "permission" ? found : null
}

export function waitingCard(view: SessionView | undefined): boolean {
  return Boolean(
    view?.running &&
      view.items.some((item) => item.kind === "tool" && item.call["_meta"]?.["loftbox/card"] && (item.call.status === "pending" || item.call.status === "in_progress")),
  )
}

export function waitingQuestion(view: SessionView | undefined): boolean {
  return pendingCard(view, "question")
}

export function unknownLine(outcome: UnknownOutcome): string {
  return outcome.reconnected ? "Reconnected. It's safe to ask the agent what happened." : "Lost the workspace connection mid-turn."
}

export type UsageLimit = { readonly line: string }

const BUDGET_SIGNAL = /loftbox_budget/i
const LIMIT_SIGNAL = /\b429\b|rate[ _-]?limit|usage[ _-]?limit|quota|limit reached|too many requests/i
const LIMIT_WINDOW = /\b(hourly|daily|weekly|monthly)\b/i
const LIMIT_SIZED_WINDOW = /\b(\d+)[- ]?(hour|day|week|month)s?\b/i
const LIMIT_RESET = /(?:resets?|try again|available again|retry after)\s*(at|on|in)?\s*([^.,;\n)]+)/i

function windowOf(text: string): string | null {
  const named = LIMIT_WINDOW.exec(text)?.[1]
  if (named) return named[0]?.toUpperCase() + named.slice(1).toLowerCase()
  const sized = LIMIT_SIZED_WINDOW.exec(text)
  if (!sized) return null
  return `${sized[1]}-${(sized[2] ?? "").toLowerCase()}`
}

function resetOf(text: string): string | null {
  const found = LIMIT_RESET.exec(text)
  const when = found?.[2]?.trim()
  if (!when) return null
  return `${found?.[1] ? `${found[1]} ` : ""}${when}`
}

export function limitOf(stopReason: string | undefined, message: string | undefined): UsageLimit | null {
  const text = `${stopReason ?? ""} ${message ?? ""}`.trim()
  if (text.length === 0 || BUDGET_SIGNAL.test(text) || !LIMIT_SIGNAL.test(text)) return null
  const window = windowOf(text)
  const reset = resetOf(text)
  const base = window ? `${window} limit reached` : "Usage limit reached"
  return { line: reset ? `${base} · resets ${reset}` : `${base}.` }
}

function lastOutcome(view: SessionView | undefined): TimelineItem | undefined {
  return view && !view.running ? view.items.at(-1) : undefined
}

export function statusOf(state: WorkspaceState, session: SessionSummary): TaskStatus {
  const view = state.views[session.id]
  if (pendingPermission(view)) return "approval"
  if (session.pendingPermission) return "approval"
  if (waitingCard(view)) return "waiting-user"
  if (view?.outcomeUnknown && !state.settled[session.id]) return "unknown"
  const outcome = lastOutcome(view)
  if (outcome?.kind === "limit") return "waiting-user"
  if (outcome?.kind === "error") return "failed"
  if (session.busy || view?.running) return "working"
  if (state.unread[session.id]) return "unread"
  if (state.settled[session.id]) return "settled"
  return "idle"
}

export function attentionOf(state: WorkspaceState, session: SessionSummary): Attention {
  const status = statusOf(state, session)
  if (status === "approval" || status === "waiting-user" || status === "unknown" || status === "failed") return "needs-you"
  if (status === "working") return "working"
  if (status === "unread") return "unread"
  return null
}

export function needsYouReason(state: WorkspaceState, session: SessionSummary): string | null {
  const status = statusOf(state, session)
  if (status === "approval") return "Approval needed"
  if (status === "unknown") {
    const outcome = state.views[session.id]?.outcomeUnknown
    return outcome ? unknownLine(outcome) : "Outcome unknown"
  }
  if (status === "failed") return "Couldn't finish"
  if (status !== "waiting-user") return null
  const outcome = lastOutcome(state.views[session.id])
  if (outcome?.kind === "limit") return outcome.line
  const view = state.views[session.id]
  const card = view?.items.findLast(
    (item) => item.kind === "tool" && item.call["_meta"]?.["loftbox/card"] && (item.call.status === "pending" || item.call.status === "in_progress"),
  )
  const kind = card && card.kind === "tool" ? cardKind(card.call) : null
  if (kind === "handoff") return "Your turn on the desktop"
  return "Waiting for your answer"
}

export function lastPrompt(view: SessionView): Prompt | null {
  const found = view.items.findLast((item) => item.kind === "user")
  return found && found.kind === "user" ? { text: found.text, attachments: [...found.attachments] } : null
}

const VAULT_ERROR = "Couldn't open this agent's sign-in storage. Reload the page to try again."

export function vaultNeedsYou(state: WorkspaceState, agent: string): boolean {
  const vault = state.vaults[agent]
  return vault?.lost === true || vault?.resetting === true
}

function endTurnWithError(view: SessionView, message: string, stopReason?: string): void {
  const limit = limitOf(stopReason, message)
  if (limit) view.items.push({ kind: "limit", key: nextKey("limit"), at: Date.now(), line: limit.line, details: message })
  else view.items.push({ kind: "error", key: nextKey("error"), at: Date.now(), message })
}

export function createWorkspace(channel: AcpChannel, keys: VaultKeys = createVaultKeys()) {
  const [state, setState] = createStore<WorkspaceState>({
    agents: [],
    signInPrompts: [],
    signIn: {},
    vaults: {},
    sessions: [],
    sessionsLoaded: false,
    views: {},
    unread: {},
    settled: readSettled(),
    commands: {},
    activeId: null,
    phase: "live",
    pendingNew: null,
  })

  const view = (id: string, draft: WorkspaceState): SessionView => {
    draft.views[id] ??= emptyView()
    return draft.views[id]
  }

  const dispatch = (id: string, prompt: Prompt) => channel.send({ type: "prompt", id, content: contentOf(prompt) })

  const attached = new Set<string>()

  const heard = (draft: WorkspaceState, id: string) => {
    const open = draft.views[id]
    if (open) open.outcomeUnknown = null
  }

  const vaultViews = new Map<string, VaultView>()
  const vaultAttempts = new Map<string, string>()
  const vaultStates = new Map<string, AgentInfo["vault"]>()
  const setVault = (agent: string, next: VaultView) => {
    vaultViews.set(agent, next)
    setState((draft) => {
      draft.vaults[agent] = next
    })
  }

  const vaultFailed = (agent: string) => {
    setVault(agent, { busy: false, lost: false })
    setState((draft) => {
      draft.signIn[agent] = { busy: false, error: VAULT_ERROR }
    })
  }

  const openVault = async (agent: AgentInfo) => {
    const id = agent.vaultId
    const vaultState = agent.vault
    if (!id || vaultState === undefined || vaultState === "open") return
    const current = vaultViews.get(agent.name)
    if (current?.busy || current?.lost || current?.resetting) return
    setVault(agent.name, { busy: true, lost: false })
    let type: "vault.create" | "vault.unlock" = "vault.unlock"
    let key: string | null = null
    try {
      if (vaultState === "absent") {
        type = "vault.create"
        key = await keys.claim(id)
      } else key = await keys.get(id)
    } catch (error) {
      void error
      vaultFailed(agent.name)
      return
    }
    if (key === null) {
      setVault(agent.name, { busy: false, lost: true })
      return
    }
    const attempt = `${type}:${key}`
    if (vaultAttempts.get(agent.name) === attempt) {
      setVault(agent.name, { busy: false, lost: false })
      return
    }
    vaultAttempts.set(agent.name, attempt)
    channel.send({ type, agent: agent.name, key })
  }

  const syncVaults = (agents: readonly AgentInfo[]) => {
    for (const agent of agents) {
      const was = vaultStates.get(agent.name)
      vaultStates.set(agent.name, agent.vault)
      if (agent.vault === "open") {
        vaultAttempts.delete(agent.name)
        if (vaultViews.has(agent.name)) setVault(agent.name, { busy: false, lost: false })
        continue
      }
      if (was !== undefined && was !== agent.vault) {
        const current = vaultViews.get(agent.name)
        if (current?.busy || current?.lost) setVault(agent.name, { busy: false, lost: false })
      }
      void openVault(agent)
    }
  }

  const receive = (message: ServerMessage) => {
    let resume = null as { id: string; prompt: Prompt } | null
    let restart = null as { agent: string; prompt: Prompt | null } | null
    let settledSnapshot: Record<string, boolean> | null = null
    let vaultAgents = null as readonly AgentInfo[] | null
    let vaultReply = null as { agent: string; view: VaultView } | null
    setState((draft) => {
      switch (message.type) {
        case "agents":
          draft.agents = message.agents.map((agent) => ({
            ...agent,
            default: agent.default || agent.name === message.defaultAgent,
          }))
          vaultAgents = message.agents
          return
        case "vault": {
          const current = vaultViews.get(message.agent)
          if (message.ok) vaultReply = { agent: message.agent, view: { busy: false, lost: false } }
          else if (message.code === "exists") vaultReply = { agent: message.agent, view: { ...(current ?? { busy: false, lost: false }), busy: false } }
          else if (message.code === "wrong-key") vaultReply = { agent: message.agent, view: { busy: false, lost: true } }
          else {
            vaultReply = { agent: message.agent, view: { busy: false, lost: false } }
            draft.signIn[message.agent] = { busy: false, error: VAULT_ERROR }
          }
          return
        }
        case "sessions": {
          draft.sessionsLoaded = true
          const wasBusy = new Set(draft.sessions.filter((s) => s.busy).map((s) => s.id))
          for (const s of message.sessions) {
            const decision = admitUnread({
              activeId: draft.activeId,
              sessionId: s.id,
              settled: Boolean(draft.settled[s.id]),
              wasBusy: wasBusy.has(s.id),
              nowBusy: s.busy,
            })
            if (decision.admit) draft.unread[s.id] = true
            if (s.busy && draft.settled[s.id]) {
              delete draft.settled[s.id]
              settledSnapshot = plainSettled(draft.settled)
            }
          }
          draft.sessions = [...message.sessions]
          return
        }
        case "session": {
          const meta = message.session
          const summary: SessionSummary = {
            id: meta.id,
            agent: meta.agent,
            title: meta.title.trim().length > 0 ? meta.title : "New task",
            created: meta.created,
            updated: meta.updated,
            busy: message.busy === true,
            pendingPermission: message.pendingPermission,
          }
          const index = draft.sessions.findIndex((s) => s.id === meta.id)
          if (index >= 0) draft.sessions[index] = { ...draft.sessions[index], ...summary }
          else draft.sessions = [summary, ...draft.sessions]
          if (summary.busy && draft.settled[meta.id]) {
            delete draft.settled[meta.id]
            settledSnapshot = plainSettled(draft.settled)
          }
          const pending = draft.pendingNew
          const created = pending !== null && pending.agent === meta.agent
          const follow = created ? pending.prompt : null
          if (created) draft.pendingNew = null
          if (created || draft.activeId === meta.id) draft.activeId = meta.id
          const previous = draft.views[meta.id]
          const v = view(meta.id, draft)
          attached.add(meta.id)
          if (!created && previous) {
            v.items = []
            v.plan = null
            v.planExpired = false
            v.usage = null
          }
          if (message.configOptions) v.config = message.configOptions.map((option) => ({ ...option }))
          v.running = summary.busy || follow !== null
          if (follow !== null) resume = { id: meta.id, prompt: follow }
          return
        }
        case "update": {
          const v = draft.views[message.id]
          if (v) applyUpdate(v, message.update)
          const owner = draft.sessions.find((s) => s.id === message.id)?.agent
          if (owner && message.update.sessionUpdate === "available_commands_update") {
            draft.commands[owner] = message.update.availableCommands.map((command) => ({ ...command }))
          }
          return
        }
        case "permission":
          heard(draft, message.id)
          if (draft.settled[message.id]) {
            delete draft.settled[message.id]
            settledSnapshot = plainSettled(draft.settled)
          }
          markPending(draft.sessions, message.id, {
            requestId: message.requestId,
            title: typeof message.toolCall.title === "string" ? message.toolCall.title : undefined,
          })
          draft.views[message.id]?.items.push({
            kind: "permission",
            key: nextKey("permission"),
            at: Date.now(),
            requestId: message.requestId,
            toolCall: message.toolCall,
            options: message.options,
            answer: null,
            closed: null,
          })
          return
        case "turn": {
          heard(draft, message.id)
          const v = draft.views[message.id]
          if (message.status === "started") {
            if (v) v.running = true
            setBusy(draft.sessions, message.id, true)
            if (draft.settled[message.id]) {
              delete draft.settled[message.id]
              settledSnapshot = plainSettled(draft.settled)
            }
            return
          }
          if (v) {
            endTurn(v, message.status)
            if (message.status === "error") {
              endTurnWithError(v, message.error ?? "The agent couldn't finish this turn.", message.stopReason)
            }
          }
          clearPending(draft.sessions, message.id)
          setBusy(draft.sessions, message.id, false)
          if (message.status === "error" && draft.settled[message.id]) {
            delete draft.settled[message.id]
            settledSnapshot = plainSettled(draft.settled)
          }
          const unread = admitUnread({
            activeId: draft.activeId,
            sessionId: message.id,
            settled: Boolean(draft.settled[message.id]),
            wasBusy: true,
            nowBusy: false,
          })
          if (unread.admit) draft.unread[message.id] = true
          const queued = message.status === "finished" && v ? v.queue.shift() : undefined
          if (queued && v) {
            v.running = true
            setBusy(draft.sessions, message.id, true)
            resume = { id: message.id, prompt: queued }
          }
          return
        }
        case "authenticated": {
          draft.signIn[message.agent] = {
            busy: false,
            error: message.ok ? null : "Sign-in didn't finish. Start it again when you're ready.",
          }
          draft.signInPrompts = draft.signInPrompts.filter((p) => p.agent !== message.agent)
          if (message.ok) {
            draft.agents = draft.agents.map((agent) => (agent.name === message.agent ? { ...agent, connected: true, needsSignIn: false } : agent))
            const pending = draft.pendingNew
            if (pending !== null && pending.agent === message.agent) restart = { agent: pending.agent, prompt: pending.prompt }
          }
          return
        }
        case "elicitation":
          if (!draft.signInPrompts.some((p) => p.requestId === message.requestId)) {
            draft.signInPrompts.push({ agent: message.agent, requestId: message.requestId, message: message.message, url: message.url, accepted: false })
          }
          return
        case "elicitation.done":
          draft.signInPrompts = draft.signInPrompts.filter((p) => p.requestId !== message.requestId)
          return
        case "error":
          if (message.agent && !message.id) {
            draft.signIn[message.agent] = { busy: false, error: message.message }
            return
          }
          if (message.id && draft.views[message.id]) {
            const v = view(message.id, draft)
            heard(draft, message.id)
            v.running = false
            endTurnWithError(v, message.message)
            clearPending(draft.sessions, message.id)
            if (draft.settled[message.id]) {
              delete draft.settled[message.id]
              settledSnapshot = plainSettled(draft.settled)
            }
          }
          return
      }
    })
    if (settledSnapshot !== null) writeSettled(settledSnapshot)
    if (resume) dispatch(resume.id, resume.prompt)
    if (restart) {
      if (restart.prompt) channel.send({ type: "session.new", agent: restart.agent, title: titleOf(restart.prompt) })
      else channel.send({ type: "session.new", agent: restart.agent })
    }
    if (vaultReply) setVault(vaultReply.agent, vaultReply.view)
    if (vaultAgents) syncVaults(vaultAgents)
  }

  useSubscription(() => channel.subscribe(receive))
  useSubscription(() => {
    const onPhase = channel.onPhase
    if (!onPhase) return () => undefined
    let previous: ConnectionPhase | null = null
    let listening = true
    const unsubscribe = onPhase((phase) => {
      queueMicrotask(() => {
        if (!listening) return
        const resumed = phase === "live" && (previous === "reconnecting" || previous === "offline")
        previous = phase
        setState((draft) => {
          draft.phase = phase
          if (phase !== "live") {
            for (const session of draft.sessions) {
              clearPending(draft.sessions, session.id)
              const existing = draft.views[session.id]
              if (!session.busy && !existing?.running) continue
              const marked = existing ?? (draft.views[session.id] = emptyView())
              if (!marked.outcomeUnknown) marked.outcomeUnknown = { reconnected: false }
            }
            return
          }
          for (const open of Object.values(draft.views)) {
            if (open.outcomeUnknown) open.outcomeUnknown = { reconnected: true }
          }
        })
        if (!resumed) return
        channel.send({ type: "sessions.list" })
        if (state.activeId) {
          attached.add(state.activeId)
          channel.send({ type: "session.attach", id: state.activeId })
        }
      })
    })
    return () => {
      listening = false
      unsubscribe()
    }
  })
  channel.send({ type: "sessions.list" })

  const answer = (id: string, requestId: string, optionId: string) => {
    setState((draft) => {
      for (const item of view(id, draft).items) {
        if (item.kind === "permission" && item.requestId === requestId) item.answer = optionId
      }
      clearPending(draft.sessions, id, requestId)
    })
    channel.send({ type: "permission", id, requestId, optionId })
  }

  const prompt = (id: string, value: Prompt, first = false) => {
    let queued = false
    setState((draft) => {
      const v = view(id, draft)
      if (v.running && !waitingQuestion(v)) {
        const entry = { ...value, attachments: [...value.attachments], key: nextKey("queued") }
        if (first) v.queue.unshift(entry)
        else v.queue.push(entry)
        queued = true
      } else v.running = true
    })
    if (!queued) dispatch(id, value)
  }

  return {
    state,
    open(id: string) {
      const attach = !attached.has(id)
      attached.add(id)
      setState((draft) => {
        draft.activeId = id
        draft.views[id] ??= emptyView()
        delete draft.unread[id]
      })
      if (attach) channel.send({ type: "session.attach", id })
    },
    clear() {
      setState((draft) => {
        draft.activeId = null
        draft.pendingNew = null
      })
    },
    start(agent: string, value: Prompt | null = null) {
      setState((draft) => {
        draft.pendingNew = { agent, prompt: value }
        draft.activeId = null
      })
      if (value) channel.send({ type: "session.new", agent, title: titleOf(value) })
      else channel.send({ type: "session.new", agent })
    },
    prompt,
    redirect(id: string, value: Prompt) {
      const pending = pendingPermission(state.views[id])
      const decline = pending?.options.find((o) => o.kind === "reject_once") ?? pending?.options.find((o) => o.kind === "reject_always")
      if (pending && decline) answer(id, pending.requestId, decline.optionId)
      prompt(id, value, true)
    },
    unqueue(id: string, key: string) {
      setState((draft) => {
        const v = view(id, draft)
        v.queue = v.queue.filter((q) => q.key !== key)
      })
    },
    sendQueued(id: string, key: string) {
      const queued = state.views[id]?.queue.find((q) => q.key === key)
      if (!queued || state.views[id]?.running) return
      setState((draft) => {
        const v = view(id, draft)
        v.queue = v.queue.filter((q) => q.key !== key)
      })
      prompt(id, { text: queued.text, attachments: [...queued.attachments] })
    },
    retry(id: string) {
      const v = state.views[id]
      const last = v ? lastPrompt(v) : null
      if (last) prompt(id, last)
    },
    cancel(id: string) {
      channel.send({ type: "cancel", id })
    },
    answer,
    settle(id: string) {
      let snapshot: Record<string, boolean> | null = null
      setState((draft) => {
        draft.settled[id] = true
        delete draft.unread[id]
        snapshot = plainSettled(draft.settled)
      })
      if (snapshot !== null) writeSettled(snapshot)
    },
    unsettle(id: string) {
      let snapshot: Record<string, boolean> | null = null
      setState((draft) => {
        delete draft.settled[id]
        snapshot = plainSettled(draft.settled)
      })
      if (snapshot !== null) writeSettled(snapshot)
    },
    reconnect() {
      channel.reconnect?.()
    },
    continueTask(id: string) {
      prompt(id, { text: "Continue from where you stopped without repeating completed steps.", attachments: [] })
    },
    signIn(agent: string, methodId: string) {
      setState((draft) => {
        draft.signIn[agent] = { busy: true, error: null }
      })
      channel.send({ type: "authenticate", agent, methodId })
    },
    async signInAgain(agent: string) {
      const info = state.agents.find((a) => a.name === agent)
      if (!info?.vaultId) return
      setVault(agent, { busy: true, lost: false, resetting: true })
      setState((draft) => {
        draft.signIn[agent] = { busy: false, error: null }
      })
      try {
        channel.send({ type: "vault.reset", agent, key: await keys.replace(info.vaultId) })
      } catch (error) {
        void error
        vaultFailed(agent)
      }
    },
    signInTerminalStarted(agent: string) {
      setState((draft) => {
        draft.signIn[agent] = { busy: true, error: null }
      })
    },
    answerSignIn(requestId: string, action: ElicitationAction) {
      setState((draft) => {
        if (action === "accept") {
          for (const p of draft.signInPrompts) if (p.requestId === requestId) p.accepted = true
        } else draft.signInPrompts = draft.signInPrompts.filter((p) => p.requestId !== requestId)
      })
      channel.send({ type: "elicitation", requestId, action })
    },
    configure(id: string, configId: string, value: string) {
      setState((draft) => {
        const option = view(id, draft).config.find((o) => o.id === configId)
        if (option && option.type === "select") option.currentValue = value
      })
      channel.send({ type: "config", id, configId, value })
    },
  }
}

export type Workspace = ReturnType<typeof createWorkspace>
