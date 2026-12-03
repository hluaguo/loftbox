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
import type { AccountAction, AcpChannel, AgentInfo, ClientMessage, ConnectionPhase, ElicitationAction, PendingPermission, ServerMessage, SessionSummary, VaultKeys } from "@loftbox/shared/api"
import { createVaultKeys } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { createStore, reconcile } from "solid-js"
import { admitUnread, type TaskStatus } from "./attention.ts"
import { readWorkspaceStorage, writeWorkspaceStorage } from "./storage.ts"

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
  // Earlier items have no actionable permissions. A repeated live prompt can reopen one.
  permissionScanStart: number
  plan: PlanEntry[] | null
  planExpired: boolean
  config: SessionConfigOption[]
  usage: SessionUsage | null
  running: boolean
  queue: QueuedPrompt[]
  commands: AvailableCommand[]
  outcomeUnknown: UnknownOutcome | null
  actionError: string | null
  chunkBoundary: boolean
}

export type UnknownOutcome = { readonly reconnected: boolean }

export type SignInPrompt = {
  readonly agent: string
  readonly requestId: string
  readonly message: string
  readonly url: string
  accepted: boolean
}

export type SignInState = { busy: boolean; error: string | null; accountAction?: AccountAction; cancelRequested?: boolean }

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
  pendingNew: { readonly agent: string; readonly prompt: Prompt | null; readonly requestId: string; readonly waitingAuth?: boolean } | null
  newTaskError: string | null
}

export type Attention = "needs-you" | "working" | "unread" | null

export const WORKSPACE_ROOT = "/var/lib/loft/workspace"

export const SETTLED_KEY = "loftbox:settled:v1"

export function readSettled(tenant: string | null): Record<string, boolean> {
  const raw = readWorkspaceStorage(tenant, SETTLED_KEY)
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

export function writeSettled(tenant: string | null, ids: Record<string, boolean>): void {
  writeWorkspaceStorage(tenant, SETTLED_KEY, JSON.stringify(plainSettled(ids)))
}

function cardKind(call: ToolCallState): string | null {
  const card = call["_meta"]?.["loftbox/card"]
  if (typeof card !== "object" || card === null) return null
  const kind = Reflect.get(card, "kind")
  return typeof kind === "string" ? kind : null
}

function pendingCard(view: SessionView | undefined, kind: string): boolean {
  if (!view || view.items.at(-1)?.kind === "stopped" || view.items.at(-1)?.kind === "error" || view.items.at(-1)?.kind === "limit") return false
  const start = view.items.findLastIndex((item) => item.kind === "user")
  return view.items.slice(start + 1).some((item) => item.kind === "tool" && cardKind(item.call) === kind && (item.call.status === "pending" || item.call.status === "in_progress"))
}

export function emptyView(): SessionView {
  return { items: [], permissionScanStart: 0, plan: null, planExpired: false, config: [], usage: null, running: false, queue: [], commands: [], outcomeUnknown: null, actionError: null, chunkBoundary: true }
}

let keySeq = 0
function nextKey(prefix: string): string {
  keySeq += 1
  return `${prefix}-${keySeq}`
}

function requestKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function enqueue(value: Prompt): QueuedPrompt {
  return { text: value.text, attachments: [...value.attachments], key: nextKey("queued") }
}

function attachmentOf(block: ContentBlock): string | null {
  if (block.type !== "resource_link") return null
  const prefix = `file://${WORKSPACE_ROOT}/`
  if (!block.uri.startsWith(prefix)) return block.name
  try {
    return workspaceRelative(decodeURIComponent(block.uri.slice(prefix.length)))
  } catch {
    return block.name
  }
}

export function workspaceRelative(path: string): string | null {
  const relative = path.startsWith("/") ? (path.startsWith(`${WORKSPACE_ROOT}/`) ? path.slice(WORKSPACE_ROOT.length + 1) : "") : path
  const segments = relative.split("/")
  if (segments.includes("..")) return null
  return segments.filter((segment) => segment !== "" && segment !== ".").join("/") || null
}

export function contentOf(prompt: Prompt): ContentBlock[] {
  return [
    { type: "text", text: prompt.text },
    ...prompt.attachments.map(
      (path): ContentBlock => ({ type: "resource_link", name: path, uri: `file://${WORKSPACE_ROOT}/${path.split("/").map(encodeURIComponent).join("/")}` }),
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
  if (index >= 0 && current) Object.assign(current, { busy })
}

function markPending(sessions: SessionSummary[], id: string, pending: PendingPermission): void {
  const index = sessions.findIndex((session) => session.id === id)
  const current = sessions[index]
  if (index >= 0 && current) Object.assign(current, { pendingPermission: pending })
}

function clearPending(sessions: SessionSummary[], id: string, requestId?: string): void {
  const index = sessions.findIndex((session) => session.id === id)
  const current = sessions[index]
  if (!current?.pendingPermission) return
  if (requestId !== undefined && current.pendingPermission.requestId !== requestId) return
  Object.assign(current, { pendingPermission: undefined })
}

function appendChunk(view: SessionView, kind: "user" | "agent" | "thought", block: ContentBlock, at: number) {
  const last = view.items.at(-1)
  const attachment = kind === "user" ? attachmentOf(block) : null
  const text = block.type === "text" ? block.text : ""
  if (!view.chunkBoundary && last && last.kind === kind) {
    last.text += text
    if (attachment && last.kind === "user" && !last.attachments.includes(attachment)) last.attachments.push(attachment)
    return
  }
  view.chunkBoundary = false
  if (kind === "user") view.items.push({ kind, key: nextKey(kind), at, text, attachments: attachment ? [attachment] : [] })
  else view.items.push({ kind, key: nextKey(kind), at, text })
}

function present<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

function settled(status: ToolCallState["status"]): boolean {
  return status === "completed" || status === "failed"
}

function mergeToolCall(target: Extract<TimelineItem, { kind: "tool" }>, update: ToolCallUpdate, at: number) {
  const call = target.call
  if (present(update.title)) call.title = update.title
  if (present(update.kind)) call.kind = update.kind
  if (present(update.status)) call.status = update.status
  if (present(update.content)) call.content = update.content
  if (present(update.locations)) call.locations = update.locations
  if (update.rawOutput !== undefined) call.rawOutput = update.rawOutput
  if (settled(call.status) && target.doneAt === null) target.doneAt = at
}

export function applyUpdate(view: SessionView, update: SessionUpdate, at = Date.now()) {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      appendChunk(view, "user", update.content, at)
      return
    case "agent_message_chunk":
      appendChunk(view, "agent", update.content, at)
      return
    case "agent_thought_chunk":
      appendChunk(view, "thought", update.content, at)
      return
    case "tool_call": {
      const existing = view.items.find((item) => item.kind === "tool" && item.call.toolCallId === update.toolCallId)
      if (existing && existing.kind === "tool") mergeToolCall(existing, update, at)
      else {
        view.items.push({ kind: "tool", key: nextKey("tool"), at, doneAt: settled(update.status) ? at : null, call: { ...update } })
      }
      return
    }
    case "tool_call_update": {
      const existing = view.items.find((item) => item.kind === "tool" && item.call.toolCallId === update.toolCallId)
      if (existing && existing.kind === "tool") mergeToolCall(existing, update, at)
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

export function endTurn(view: SessionView, status: TurnEnd, at = Date.now()): void {
  view.running = false
  view.chunkBoundary = true
  closePermissions(view)
  if (view.plan !== null && view.plan.some((entry) => entry.status !== "completed")) view.planExpired = true
  if (status === "cancelled") view.items.push({ kind: "stopped", key: nextKey("stopped"), at })
}

function closePermissions(view: SessionView, keep?: ReadonlySet<string>) {
  let nextStart = view.items.length
  for (let index = view.permissionScanStart; index < view.items.length; index++) {
    const item = view.items[index]
    if (item?.kind !== "permission" || item.answer !== null || item.closed !== null) continue
    if (keep?.has(item.requestId)) {
      nextStart = Math.min(nextStart, index)
      continue
    }
    const tool = view.items.find((t) => t.kind === "tool" && t.call.toolCallId === item.toolCall.toolCallId)
    const status = tool && tool.kind === "tool" ? tool.call.status : null
    item.closed = status === "completed" ? "allowed" : status === "failed" ? "declined" : "unanswered"
  }
  view.permissionScanStart = nextStart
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
    for (const location of declared) {
      const path = workspaceRelative(location.path)
      if (path === null) partial = true
      else if (!files.includes(path)) files.push(path)
    }
  }
  return { files, partial }
}

export function pendingPermission(view: SessionView | undefined): Extract<TimelineItem, { kind: "permission" }> | null {
  if (view) {
    for (let index = view.items.length - 1; index >= view.permissionScanStart; index--) {
      const item = view.items[index]
      if (item?.kind === "permission" && item.answer === null && item.closed === null) return item
    }
  }
  return null
}

export function waitingCard(view: SessionView | undefined): boolean {
  return Boolean(
    view && (view.running || waitingQuestion(view)) &&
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

function endTurnWithError(view: SessionView, message: string, stopReason?: string, at = Date.now()): void {
  const limit = limitOf(stopReason, message)
  if (limit) view.items.push({ kind: "limit", key: nextKey("limit"), at, line: limit.line, details: message })
  else view.items.push({ kind: "error", key: nextKey("error"), at, message })
}

type NewTask = NonNullable<WorkspaceState["pendingNew"]>

type PromptRequest = {
  id: string
  prompt: QueuedPrompt
  onDispatched?: () => void
}

type ConfigRequest = {
  id: string
  configId: string
  value: string
}

function messageTime(at: string | undefined, replay = false): number {
  const value = at === undefined ? NaN : Date.parse(at)
  return Number.isFinite(value) ? value : replay ? 0 : Date.now()
}

const CONNECTION_ERROR = "The workspace connection isn't ready. Try again after it reconnects."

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
    settled: {},
    commands: {},
    activeId: null,
    phase: "live",
    pendingNew: null,
    newTaskError: null,
  })

  const view = (id: string, draft: WorkspaceState): SessionView => {
    draft.views[id] ??= emptyView()
    return draft.views[id]
  }

  let storageTenant: string | null = null
  let phase: ConnectionPhase = "live"
  let connectionGeneration = 0
  let attachedId: string | null = null
  let attachRequest: { id: string; requestId: string } | null = null
  let awaitingSessions = false
  let resyncing = false
  let firstDispatch: (() => void) | undefined
  const replaying = new Set<string>()
  const replayPending = new Map<string, Set<string>>()
  const prompts = new Map<string, PromptRequest>()
  const queuedCallbacks = new Map<string, () => void>()
  const configRequests = new Map<string, ConfigRequest>()
  const confirmedConfig = new Map<string, SessionConfigOption[]>()

  const send = (message: ClientMessage): boolean => phase === "live" && channel.send(message) !== false
  const canDispatch = (id: string): boolean => phase === "live" && !resyncing && attachRequest?.id !== id && !replaying.has(id)
  const saveSettled = (draft: WorkspaceState) => writeSettled(storageTenant, plainSettled(draft.settled))

  const attach = (id: string, force = false) => {
    if (phase !== "live" || (resyncing && awaitingSessions)) return
    if (!force && (attachRequest?.id === id || (attachRequest === null && attachedId === id))) return
    const requestId = requestKey()
    attachRequest = { id, requestId }
    if (!send({ type: "session.attach", id, requestId })) {
      attachRequest = null
      resyncing = false
      setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
    }
  }

  const dispatch = (id: string, entry: QueuedPrompt, onDispatched?: () => void): boolean => {
    if (!canDispatch(id)) return false
    const requestId = requestKey()
    prompts.set(requestId, { id, prompt: entry, onDispatched })
    if (!send({ type: "prompt", id, content: contentOf(entry), requestId })) {
      prompts.delete(requestId)
      return false
    }
    setState((draft) => {
      const v = view(id, draft)
      v.running = true
      v.actionError = null
      v.queue = v.queue.filter((q) => q.key !== entry.key)
    })
    return true
  }

  const applyConfig = (id: string, v: SessionView, options?: readonly SessionConfigOption[]) => {
    if (options !== undefined) confirmedConfig.set(id, options.map((option) => ({ ...option })))
    v.config = (confirmedConfig.get(id) ?? []).map((option) => ({ ...option }))
    for (const request of configRequests.values()) {
      if (request.id !== id) continue
      const option = v.config.find((o) => o.id === request.configId)
      if (option?.type === "select") option.currentValue = request.value
    }
  }

  const applySummaryStatus = (draft: WorkspaceState, summary: SessionSummary, wasBusy: boolean) => {
    const v = draft.views[summary.id]
    if (v) {
      v.running = summary.busy
      if (!summary.pendingPermission) {
        for (let i = v.permissionScanStart; i < v.items.length; i++) {
          const item = v.items[i]
          if (item?.kind === "permission" && item.answer === null && item.closed === null) item.closed = "unanswered"
        }
        v.permissionScanStart = v.items.length
      }
    }
    const decision = admitUnread({
      activeId: draft.activeId,
      sessionId: summary.id,
      settled: Boolean(draft.settled[summary.id]),
      wasBusy,
      nowBusy: summary.busy,
    })
    if (decision.admit) draft.unread[summary.id] = true
    if (summary.busy && draft.settled[summary.id]) {
      delete draft.settled[summary.id]
      saveSettled(draft)
    }
  }

  const copySummary = (summary: SessionSummary) => ({
    ...summary, pendingPermission: summary.pendingPermission ? { ...summary.pendingPermission } : undefined,
  })

  const upsertSummary = (draft: WorkspaceState, summary: SessionSummary) => {
    const wasBusy = draft.sessions.find((s) => s.id === summary.id)?.busy === true
    const next = [copySummary(summary), ...draft.sessions.filter((s) => s.id !== summary.id)]
    reconcile(next.sort((a, b) => b.updated.localeCompare(a.updated)), "id")(draft.sessions)
    applySummaryStatus(draft, summary, wasBusy)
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
    if (phase !== "live" || !id || vaultState === undefined || vaultState === "open") return
    const current = vaultViews.get(agent.name)
    if (current?.busy || current?.lost || current?.resetting) return
    const generation = connectionGeneration
    setVault(agent.name, { busy: true, lost: false })
    let type: "vault.create" | "vault.unlock" = "vault.unlock"
    let key: string | null = null
    try {
      if (vaultState === "absent") {
        type = "vault.create"
        key = await keys.claim(id)
      } else key = await keys.get(id)
    } catch {
      if (generation === connectionGeneration) vaultFailed(agent.name)
      return
    }
    if (generation !== connectionGeneration) return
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
    if (!send({ type, agent: agent.name, key })) {
      vaultAttempts.delete(agent.name)
      vaultFailed(agent.name)
    }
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

  const requestNew = (pending: NewTask) => send({
    type: "session.new",
    agent: pending.agent,
    title: pending.prompt ? titleOf(pending.prompt) : undefined,
    requestId: pending.requestId,
  })

  const failNew = (message: string) => {
    firstDispatch = undefined
    setState((draft) => {
      draft.pendingNew = null
      draft.newTaskError = message
    })
  }

  const sendNext = (id: string, entry: QueuedPrompt) => {
    const callback = queuedCallbacks.get(entry.key)
    if (dispatch(id, entry, callback)) {
      queuedCallbacks.delete(entry.key)
      return true
    }
    return false
  }

  const receive = (message: ServerMessage) => {
    let resume: { id: string; prompt: QueuedPrompt; callback?: () => void } | null = null
    let restart: NewTask | null = null
    let vaultAgents: readonly AgentInfo[] | null = null
    let vaultReply = null as { agent: string; view: VaultView } | null
    let reattach: string | null = null
    let acknowledged: (() => void) | undefined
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
          const busy = new Map(draft.sessions.map((s) => [s.id, s.busy]))
          const summaries = new Map<string, SessionSummary>()
          for (const summary of message.sessions) {
            applySummaryStatus(draft, summary, busy.get(summary.id) === true)
            busy.set(summary.id, summary.busy)
            summaries.delete(summary.id)
            summaries.set(summary.id, copySummary(summary))
          }
          // A single summary moves ahead of equal timestamps. Preserve that order for snapshots.
          const ordered = [...summaries.values()].reverse().sort((a, b) => b.updated.localeCompare(a.updated))
          reconcile(ordered, "id")(draft.sessions)
          draft.sessionsLoaded = true
          if (awaitingSessions) {
            awaitingSessions = false
            if (draft.activeId && summaries.has(draft.activeId)) reattach = draft.activeId
            else resyncing = false
          }
          return
        }
        case "session.summary":
          upsertSummary(draft, message.summary)
          return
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
          upsertSummary(draft, summary)
          const pending = draft.pendingNew
          const created = pending !== null && message.requestId === pending.requestId && !message.replay
          const v = view(meta.id, draft)
          attachedId = meta.id
          if (created) {
            draft.pendingNew = null
            draft.activeId = meta.id
            draft.newTaskError = null
            if (pending.prompt) resume = { id: meta.id, prompt: enqueue(pending.prompt), callback: firstDispatch }
            firstDispatch = undefined
          } else {
            v.items = []
            v.permissionScanStart = 0
            v.plan = null
            v.planExpired = false
            v.usage = null
            v.commands = []
            v.chunkBoundary = true
            if (!message.replay && draft.activeId !== null && draft.activeId !== meta.id) reattach = draft.activeId
          }
          applyConfig(meta.id, v, message.configOptions ?? [])
          v.running = summary.busy
          if (message.replay) {
            replaying.add(meta.id)
            replayPending.set(meta.id, new Set())
          }
          else if (attachRequest?.id === meta.id && (!message.requestId || message.requestId === attachRequest.requestId)) {
            attachRequest = null
            resyncing = false
          }
          return
        }
        case "replay.done": {
          replaying.delete(message.id)
          const v = draft.views[message.id]
          if (v) closePermissions(v, replayPending.get(message.id))
          replayPending.delete(message.id)
          if (attachRequest?.id === message.id && (!message.requestId || message.requestId === attachRequest.requestId)) {
            attachRequest = null
            resyncing = false
          }
          return
        }
        case "update": {
          const v = draft.views[message.id]
          if (v) {
            if (message.update.sessionUpdate === "config_option_update") {
              if (!message.replay) applyConfig(message.id, v, message.update.configOptions)
            }
            else applyUpdate(v, message.update, messageTime(message.at, message.replay))
          }
          if (message.update.sessionUpdate === "available_commands_update") {
            const owner = draft.sessions.find((s) => s.id === message.id)?.agent
            if (owner) draft.commands[owner] = message.update.availableCommands.map((command) => ({ ...command }))
          }
          return
        }
        case "permission": {
          const v = view(message.id, draft)
          if (!message.replay) {
            v.outcomeUnknown = null
            if (draft.settled[message.id]) {
              delete draft.settled[message.id]
              saveSettled(draft)
            }
            markPending(draft.sessions, message.id, {
              requestId: message.requestId,
              title: typeof message.toolCall.title === "string" ? message.toolCall.title : undefined,
            })
            replayPending.get(message.id)?.add(message.requestId)
          }
          const index = v.items.findIndex((existing) => existing.kind === "permission" && existing.requestId === message.requestId)
          const item = v.items[index]
          if (item?.kind === "permission") {
            if (!message.replay) {
              item.answer = null
              item.closed = null
              v.permissionScanStart = Math.min(v.permissionScanStart, index)
            }
            return
          }
          v.items.push({
            kind: "permission",
            key: nextKey("permission"),
            at: messageTime(message.at, message.replay),
            requestId: message.requestId,
            toolCall: message.toolCall,
            options: message.options,
            answer: null,
            closed: null,
          })
          return
        }
        case "permission.resolved": {
          const v = draft.views[message.id]
          if (v) for (const item of v.items) {
            if (item.kind !== "permission" || item.requestId !== message.requestId) continue
            if (message.replay) {
              const optionId = message.outcome.outcome === "selected" ? message.outcome.optionId : null
              const option = item.options.find((choice) => choice.optionId === optionId)
              item.answer = null
              item.closed = option?.kind.startsWith("allow") ? "allowed" : option?.kind.startsWith("reject") ? "declined" : "unanswered"
            } else {
              item.answer = message.outcome.outcome === "selected" ? message.outcome.optionId : null
              item.closed = message.outcome.outcome === "cancelled" ? "unanswered" : null
            }
          }
          if (message.replay) return
          if (message.summary) upsertSummary(draft, message.summary)
          else clearPending(draft.sessions, message.id, message.requestId)
          return
        }
        case "turn": {
          const v = draft.views[message.id] ?? (!message.replay && (message.status === "error" || message.status === "cancelled") ? view(message.id, draft) : undefined)
          const at = messageTime(message.at, message.replay)
          if (message.replay) {
            if (!v) return
            if (message.status === "started") v.chunkBoundary = true
            else {
              const running = v.running
              endTurn(v, message.status, at)
              v.running = running
              if (message.status === "error") endTurnWithError(v, message.error ?? "The agent couldn't finish this turn.", message.stopReason, at)
            }
            return
          }
          if (v) v.outcomeUnknown = null
          if (message.summary) upsertSummary(draft, message.summary)
          else setBusy(draft.sessions, message.id, message.status === "started")
          if (message.status === "started") {
            if (v) {
              v.running = true
              v.chunkBoundary = true
            }
            if (draft.settled[message.id]) {
              delete draft.settled[message.id]
              saveSettled(draft)
            }
            const request = message.requestId ? prompts.get(message.requestId) : undefined
            if (request?.id === message.id) {
              prompts.delete(message.requestId ?? "")
              acknowledged = request.onDispatched
            }
            return
          }
          if (v) {
            endTurn(v, message.status, at)
            if (message.status === "error") endTurnWithError(v, message.error ?? "The agent couldn't finish this turn.", message.stopReason, at)
          }
          clearPending(draft.sessions, message.id)
          if (message.status === "error" && draft.settled[message.id]) {
            delete draft.settled[message.id]
            saveSettled(draft)
          }
          const unread = admitUnread({
            activeId: draft.activeId,
            sessionId: message.id,
            settled: Boolean(draft.settled[message.id]),
            wasBusy: true,
            nowBusy: false,
          })
          if (unread.admit) draft.unread[message.id] = true
          const queued = message.status === "finished" ? v?.queue[0] : undefined
          if (queued && canDispatch(message.id)) resume = { id: message.id, prompt: queued, callback: queuedCallbacks.get(queued.key) }
          return
        }
        case "config.result":
          if (message.requestId) configRequests.delete(message.requestId)
          if (draft.views[message.id]) applyConfig(message.id, view(message.id, draft), message.configOptions ?? [])
          return
        case "account.result": {
          const previous = draft.signIn[message.agent]
          if (previous?.accountAction && previous.accountAction !== message.operation) return
          draft.signIn[message.agent] = {
            busy: previous?.busy === true,
            error: message.ok ? null : message.message ?? "Couldn't change the provider account.",
            cancelRequested: message.ok && message.operation === "account.cancel" ? true : previous?.cancelRequested,
          }
          return
        }
        case "authenticated": {
          const cancelled = draft.signIn[message.agent]?.cancelRequested === true
          draft.signIn[message.agent] = {
            busy: false,
            error: message.ok || cancelled ? null : "Sign-in didn't finish. Start it again when you're ready.",
          }
          draft.signInPrompts = draft.signInPrompts.filter((p) => p.agent !== message.agent)
          if (message.ok) {
            draft.agents = draft.agents.map((agent) => (agent.name === message.agent ? { ...agent, connected: true, needsSignIn: false } : agent))
            const saved = draft.sessions.find((session) => session.id === draft.activeId && session.agent === message.agent && session.historyPending)
            if (saved) {
              view(saved.id, draft).actionError = null
              reattach = saved.id
            }
            const pending = draft.pendingNew
            if (pending?.agent === message.agent && pending.waitingAuth) {
              restart = { ...pending, requestId: requestKey(), waitingAuth: false }
              draft.pendingNew = restart
              draft.newTaskError = null
            }
          }
          return
        }
        case "elicitation": {
          const prompt = draft.signInPrompts.find((p) => p.requestId === message.requestId)
          if (prompt) {
            if (message.accepted) prompt.accepted = true
          } else {
            draft.signInPrompts.push({ agent: message.agent, requestId: message.requestId, message: message.message, url: message.url, accepted: message.accepted === true })
          }
          draft.signIn[message.agent] = { busy: true, error: null }
          return
        }
        case "elicitation.done":
          draft.signInPrompts = draft.signInPrompts.filter((p) => p.requestId !== message.requestId)
          return
        case "error": {
          if (message.operation === "session.new") {
            const pending = draft.pendingNew
            if (pending && pending.requestId === message.requestId) {
              const waitingAuth = message.code === "auth-required"
              draft.pendingNew = waitingAuth ? { ...pending, waitingAuth: true } : null
              if (!waitingAuth) firstDispatch = undefined
              draft.newTaskError = waitingAuth ? null : message.message
            }
            return
          }
          if (message.operation === "session.attach") {
            if (attachRequest?.requestId === message.requestId) {
              attachRequest = null
              resyncing = false
            }
          }
          if (message.operation === "sessions.list") {
            awaitingSessions = false
            resyncing = false
            draft.newTaskError = message.message
          }
          if (message.agent && !message.id) {
            draft.signIn[message.agent] = { busy: false, error: message.operation === "authenticate" && draft.signIn[message.agent]?.cancelRequested ? null : message.message }
            if (message.operation === "authenticate") draft.signInPrompts = draft.signInPrompts.filter((p) => p.agent !== message.agent)
            return
          }
          if (message.id) {
            const v = view(message.id, draft)
            v.actionError = message.message
            if (message.operation === "config" && message.requestId) {
              configRequests.delete(message.requestId)
              applyConfig(message.id, v)
            } else if (message.operation === "prompt" && message.requestId) {
              const rejected = prompts.get(message.requestId)
              if (rejected?.id === message.id) {
                prompts.delete(message.requestId)
                v.running = draft.sessions.find((s) => s.id === message.id)?.busy === true
                v.queue.unshift(rejected.prompt)
                if (rejected.onDispatched) queuedCallbacks.set(rejected.prompt.key, rejected.onDispatched)
              }
            } else if (message.operation === "permission" && message.requestId) {
              clearPending(draft.sessions, message.id, message.requestId)
              for (const item of v.items) {
                if (item.kind === "permission" && item.requestId === message.requestId) {
                  item.answer = null
                  item.closed = "unanswered"
                }
              }
            }
          }
          return
        }
      }
    })
    if (reattach !== null) attach(reattach)
    if (resume !== null) {
      const next = resume as { id: string; prompt: QueuedPrompt; callback?: () => void }
      if (dispatch(next.id, next.prompt, next.callback)) queuedCallbacks.delete(next.prompt.key)
      else setState((draft) => {
        const v = view(next.id, draft)
        if (!v.queue.some((q) => q.key === next.prompt.key)) v.queue.unshift(next.prompt)
        v.actionError = CONNECTION_ERROR
        if (next.callback) queuedCallbacks.set(next.prompt.key, next.callback)
      })
    }
    if (restart !== null && !requestNew(restart)) failNew(CONNECTION_ERROR)
    acknowledged?.()
    if (vaultReply !== null) setVault(vaultReply.agent, vaultReply.view)
    if (vaultAgents !== null) syncVaults(vaultAgents)
  }

  useSubscription(() => channel.subscribe(receive))
  let listRequested = false
  useSubscription(() => {
    if (!channel.onPhase) return () => undefined
    let listening = true
    const handlePhase = (next: ConnectionPhase, previous: ConnectionPhase) => {
      if (next === "live") {
        const resumed = previous === "reconnecting" || previous === "offline"
        if (resumed) {
          awaitingSessions = true
          resyncing = true
        }
        setState((draft) => {
          draft.phase = next
          for (const open of Object.values(draft.views)) {
            if (open.outcomeUnknown) open.outcomeUnknown = { reconnected: true }
          }
        })
        if (!listRequested || resumed || previous === "connecting") listRequested = send({ type: "sessions.list" })
        return
      }
      connectionGeneration += 1
      attachedId = null
      attachRequest = null
      replaying.clear()
      replayPending.clear()
      awaitingSessions = false
      resyncing = false
      configRequests.clear()
      vaultAttempts.clear()
      for (const [agent, current] of vaultViews) {
        if (current.busy) setVault(agent, { busy: false, lost: current.lost })
      }
      setState((draft) => {
        draft.phase = next
        for (const session of draft.sessions) {
          if (session.pendingPermission) Object.assign(session, { pendingPermission: undefined })
          const existing = draft.views[session.id]
          if (existing) {
            closePermissions(existing)
            applyConfig(session.id, existing)
          }
          if (!session.busy && !existing?.running) continue
          const marked = existing ?? (draft.views[session.id] = emptyView())
          marked.outcomeUnknown ??= { reconnected: false }
        }
        if (draft.pendingNew) {
          draft.pendingNew = null
          draft.newTaskError = "The connection closed before the task could be opened. Your draft is kept."
          firstDispatch = undefined
        }
        for (const [agent, current] of Object.entries(draft.signIn)) {
          if (current.busy || current.accountAction) draft.signIn[agent] = { busy: false, error: "Account action was interrupted by the connection. Check your sign-in when you're ready." }
        }
        draft.signInPrompts = []
        for (const request of prompts.values()) {
          const v = view(request.id, draft)
          v.actionError = "The connection closed before the prompt was acknowledged. Check the task before sending it again."
          v.outcomeUnknown ??= { reconnected: false }
        }
      })
      prompts.clear()
    }
    const unsubscribe = channel.onPhase((next) => {
      const previous = phase
      phase = next
      if (next === "live" && (previous === "reconnecting" || previous === "offline")) {
        awaitingSessions = true
        resyncing = true
      }
      queueMicrotask(() => {
        if (listening) handlePhase(next, previous)
      })
    })
    return () => {
      listening = false
      unsubscribe()
    }
  })
  if (!listRequested) listRequested = send({ type: "sessions.list" })

  const answer = (id: string, requestId: string, optionId: string): boolean => {
    if (!canDispatch(id) || !send({ type: "permission", id, requestId, optionId })) return false
    setState((draft) => {
      for (const item of view(id, draft).items) {
        if (item.kind === "permission" && item.requestId === requestId) item.answer = optionId
      }
      clearPending(draft.sessions, id, requestId)
    })
    return true
  }

  const prompt = (id: string, value: Prompt, first = false): boolean => {
    if (!canDispatch(id)) {
      setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
      return false
    }
    const entry = enqueue(value)
    let queued = false
    setState((draft) => {
      const v = view(id, draft)
      if (v.running || draft.sessions.find((s) => s.id === id)?.busy) {
        if (first) v.queue.unshift(entry)
        else v.queue.push(entry)
        queued = true
      }
    })
    if (queued || dispatch(id, entry)) return true
    setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
    return false
  }

  return {
    state,
    open(id: string) {
      let abandoned = false
      setState((draft) => {
        abandoned = draft.pendingNew !== null
        draft.pendingNew = null
        draft.newTaskError = null
        draft.activeId = id
        draft.views[id] ??= emptyView()
        delete draft.unread[id]
      })
      if (abandoned) firstDispatch = undefined
      attach(id, abandoned)
    },
    clear() {
      firstDispatch = undefined
      setState((draft) => {
        draft.activeId = null
        draft.pendingNew = null
        draft.newTaskError = null
      })
    },
    setStorageTenant(tenant: string | null) {
      if (storageTenant === tenant) return
      storageTenant = tenant
      setState((draft) => {
        draft.settled = readSettled(tenant)
        for (const session of draft.sessions) if (session.busy) delete draft.settled[session.id]
      })
    },
    start(agent: string, value: Prompt | null = null, onDispatched?: () => void): boolean {
      if (phase !== "live" || resyncing) {
        failNew(CONNECTION_ERROR)
        return false
      }
      const pending: NewTask = { agent, prompt: value, requestId: requestKey() }
      firstDispatch = onDispatched
      setState((draft) => {
        draft.pendingNew = pending
        draft.newTaskError = null
        draft.activeId = null
      })
      if (requestNew(pending)) return true
      failNew(CONNECTION_ERROR)
      return false
    },
    prompt,
    redirect(id: string, value: Prompt): boolean {
      const pending = pendingPermission(state.views[id])
      const decline = pending?.options.find((o) => o.kind === "reject_once") ?? pending?.options.find((o) => o.kind === "reject_always")
      if (pending && decline && !answer(id, pending.requestId, decline.optionId)) return false
      return prompt(id, value, true)
    },
    clearActionError(id: string) {
      setState((draft) => { view(id, draft).actionError = null })
    },
    unqueue(id: string, key: string) {
      queuedCallbacks.delete(key)
      setState((draft) => {
        const v = view(id, draft)
        v.queue = v.queue.filter((q) => q.key !== key)
      })
    },
    sendQueued(id: string, key: string) {
      const queued = state.views[id]?.queue.find((q) => q.key === key)
      if (!queued || state.views[id]?.running || state.sessions.find((s) => s.id === id)?.busy) return
      if (!sendNext(id, queued)) setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
    },
    retry(id: string) {
      const v = state.views[id]
      const last = v ? lastPrompt(v) : null
      if (last) prompt(id, last)
    },
    retryAttach(id: string) {
      setState((draft) => { view(id, draft).actionError = null })
      attach(id, true)
    },
    cancel(id: string) {
      if (!send({ type: "cancel", id })) setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
    },
    answer,
    settle(id: string) {
      setState((draft) => {
        draft.settled[id] = true
        delete draft.unread[id]
        saveSettled(draft)
      })
    },
    unsettle(id: string) {
      setState((draft) => {
        delete draft.settled[id]
        saveSettled(draft)
      })
    },
    reconnect() {
      channel.reconnect?.()
    },
    continueTask(id: string) {
      prompt(id, { text: "Continue from where you stopped without repeating completed steps.", attachments: [] })
    },
    accountAction(agent: string, action: AccountAction) {
      const current = state.signIn[agent]
      if (current?.accountAction || (current?.busy && action !== "account.cancel")) return
      const sent = send({ type: action, agent })
      setState((draft) => {
        draft.signIn[agent] = {
          busy: current?.busy === true,
          accountAction: sent ? action : undefined,
          cancelRequested: sent && action === "account.cancel" ? true : undefined,
          error: sent ? null : CONNECTION_ERROR,
        }
      })
    },
    refreshAccounts() {
      for (const agent of state.agents) {
        if (agent.accountManagement && !state.signIn[agent.name]?.busy && !state.signIn[agent.name]?.accountAction) {
          send({ type: "account.refresh", agent: agent.name })
        }
      }
    },
    signIn(agent: string, methodId: string) {
      const sent = send({ type: "authenticate", agent, methodId })
      setState((draft) => {
        draft.signIn[agent] = { busy: sent, error: sent ? null : CONNECTION_ERROR }
      })
    },
    async signInAgain(agent: string) {
      const info = state.agents.find((a) => a.name === agent)
      if (!info?.vaultId || phase !== "live") return
      const generation = connectionGeneration
      setVault(agent, { busy: true, lost: false, resetting: true })
      setState((draft) => {
        draft.signIn[agent] = { busy: false, error: null }
      })
      try {
        const key = await keys.replace(info.vaultId)
        if (generation !== connectionGeneration || !send({ type: "vault.reset", agent, key })) vaultFailed(agent)
      } catch {
        vaultFailed(agent)
      }
    },
    signInTerminalStarted(agent: string) {
      setState((draft) => {
        draft.signIn[agent] = { busy: true, error: null }
      })
    },
    signInTerminalFailed(agent: string) {
      setState((draft) => {
        if (draft.signIn[agent]?.busy) draft.signIn[agent] = { busy: false, error: "Sign-in didn't finish. Start it again when you're ready." }
      })
    },
    answerSignIn(requestId: string, action: ElicitationAction) {
      if (!send({ type: "elicitation", requestId, action })) return
      setState((draft) => {
        if (action === "accept") {
          for (const p of draft.signInPrompts) if (p.requestId === requestId) p.accepted = true
        } else draft.signInPrompts = draft.signInPrompts.filter((p) => p.requestId !== requestId)
      })
    },
    configure(id: string, configId: string, value: string) {
      const requestId = requestKey()
      if (!canDispatch(id) || !send({ type: "config", id, configId, value, requestId })) {
        setState((draft) => { view(id, draft).actionError = CONNECTION_ERROR })
        return
      }
      configRequests.set(requestId, { id, configId, value })
      setState((draft) => applyConfig(id, view(id, draft)))
    },
  }
}

export type Workspace = ReturnType<typeof createWorkspace>
