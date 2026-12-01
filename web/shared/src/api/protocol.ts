import type { RoutinesApi } from "./routines.ts"
import type {
  AuthMethod,
  ContentBlock,
  PermissionOption,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk"

export type AgentInfo = {
  readonly name: string
  readonly label: string
  readonly default?: boolean
  readonly signIn?: string
  readonly ready?: boolean
  readonly connected?: boolean
  readonly authMethods?: readonly AuthMethod[]
  readonly needsSignIn?: boolean
  readonly vault?: VaultState
  readonly vaultId?: string
  readonly accountManagement?: boolean
  readonly providerAccount?: ProviderAccount
}

export type ProviderUsageWindow = {
  readonly id: string
  readonly usedPercent: number
  readonly windowMinutes?: number
  readonly resetsAt?: string
}

export type ProviderAccount = {
  readonly state: "signed-in" | "signed-out" | "unknown"
  readonly provider: "chatgpt"
  readonly email?: string
  readonly plan?: string
  readonly workspace?: string
  readonly usage?: {
    readonly checkedAt: string
    readonly windows: readonly ProviderUsageWindow[]
    readonly unavailable?: boolean
  }
}

export type AccountAction = "account.refresh" | "account.logout" | "account.cancel"

export type VaultState = "absent" | "locked" | "open"

export type VaultOp = "vault.create" | "vault.unlock" | "vault.reset"

export type ElicitationAction = "accept" | "decline" | "cancel"

export type SessionMeta = {
  readonly id: string
  readonly agent: string
  readonly agentSessionId?: string
  readonly title: string
  readonly created: string
  readonly updated: string
}

export type TurnStatus = "started" | "finished" | "cancelled" | "error"

export type PendingPermission = {
  readonly requestId: string
  readonly title?: string
}

export type SessionSummary = {
  readonly id: string
  readonly agent: string
  readonly title: string
  readonly created: string
  readonly updated: string
  readonly busy: boolean
  readonly pendingPermission?: PendingPermission
  readonly historyPending?: boolean
}

export type ClientMessage =
  | { readonly type: "sessions.list" }
  | { readonly type: "session.new"; readonly agent: string; readonly title?: string; readonly requestId?: string }
  | { readonly type: "session.attach"; readonly id: string; readonly requestId?: string }
  | { readonly type: "prompt"; readonly id: string; readonly content: readonly ContentBlock[]; readonly requestId?: string }
  | { readonly type: "cancel"; readonly id: string }
  | { readonly type: "permission"; readonly id: string; readonly requestId: string; readonly optionId: string }
  | { readonly type: "config"; readonly id: string; readonly configId: string; readonly value: string; readonly requestId?: string }
  | { readonly type: AccountAction; readonly agent: string }
  | { readonly type: "authenticate"; readonly agent: string; readonly methodId: string }
  | { readonly type: "elicitation"; readonly requestId: string; readonly action: ElicitationAction }
  | { readonly type: VaultOp; readonly agent: string; readonly key: string }

export type ServerMessage =
  | { readonly type: "agents"; readonly defaultAgent?: string; readonly agents: readonly AgentInfo[] }
  | { readonly type: "sessions"; readonly sessions: readonly SessionSummary[] }
  | {
      readonly type: "session"
      readonly id: string
      readonly session: SessionMeta
      readonly configOptions?: readonly SessionConfigOption[]
      readonly modes?: unknown
      readonly models?: unknown
      readonly busy?: boolean
      readonly pendingPermission?: PendingPermission
      readonly requestId?: string
      readonly replay?: boolean
    }
  | { readonly type: "session.summary"; readonly id: string; readonly summary: SessionSummary }
  | { readonly type: "replay.done"; readonly id: string; readonly requestId?: string }
  | { readonly type: "update"; readonly id: string; readonly update: SessionUpdate; readonly replay?: boolean; readonly at?: string }
  | {
      readonly type: "permission"
      readonly id: string
      readonly requestId: string
      readonly toolCall: ToolCallUpdate
      readonly options: readonly PermissionOption[]
      readonly at?: string
      readonly replay?: boolean
    }
  | {
      readonly type: "permission.resolved"
      readonly id: string
      readonly requestId: string
      readonly outcome: { readonly outcome: "selected"; readonly optionId: string } | { readonly outcome: "cancelled" }
      readonly summary?: SessionSummary
      readonly replay?: boolean
      readonly at?: string
    }
  | {
      readonly type: "turn"
      readonly id: string
      readonly status: TurnStatus
      readonly stopReason?: StopReason
      readonly error?: string
      readonly busy?: boolean
      readonly requestId?: string
      readonly summary?: SessionSummary
      readonly replay?: boolean
      readonly at?: string
    }
  | {
      readonly type: "config.result"
      readonly id: string
      readonly requestId?: string
      readonly configId: string
      readonly configOptions?: readonly SessionConfigOption[]
    }
  | { readonly type: "account.result"; readonly agent: string; readonly operation: AccountAction; readonly ok: boolean; readonly message?: string }
  | { readonly type: "authenticated"; readonly agent: string; readonly methodId: string; readonly ok: boolean }
  | { readonly type: "elicitation"; readonly agent: string; readonly requestId: string; readonly message: string; readonly url: string; readonly accepted?: boolean }
  | { readonly type: "elicitation.done"; readonly agent: string; readonly requestId: string }
  | { readonly type: "vault"; readonly agent: string; readonly ok: boolean; readonly code?: string; readonly message?: string }
  | {
      readonly type: "error"
      readonly id?: string
      readonly agent?: string
      readonly message: string
      readonly requestId?: string
      readonly operation?: string
      readonly configId?: string
      readonly code?: string
    }

export type ConnectionPhase = "connecting" | "live" | "reconnecting" | "offline"

export interface AcpChannel {
  send(message: ClientMessage): void | boolean
  subscribe(listener: (message: ServerMessage) => void): () => void
  close(): void
  onPhase?(listener: (phase: ConnectionPhase) => void): () => void
  reconnect?(): void
}

export type WorkspaceEntry = {
  readonly path: string
  readonly kind: "file" | "dir"
  readonly size: number
  readonly modified: string
}

export interface FilesApi {
  list(): Promise<readonly WorkspaceEntry[]>
  listDir(path: string): Promise<readonly WorkspaceEntry[]>
  subscribe(listener: () => void, directory?: string): () => void
  downloadUrl(path: string): string
  preview(path: string, revision: number): Promise<string>
  read(path: string): Promise<string>
  put(path: string, content: Blob | string, overwrite?: boolean): Promise<void>
  remove(path: string): Promise<void>
}

export interface DesktopApi {
  viewerUrl(control: boolean, attempt: number): string
  wake(): Promise<void>
}

export type TerminalClose = {
  readonly opened: boolean
  readonly code: number
  readonly reason: string
}

export interface TerminalSession {
  readonly ready: Promise<void>
  write(data: string): void | boolean
  resize(cols: number, rows: number): void
  close(): void
}

export interface TerminalApi {
  open(onData: (text: string) => void, onClose?: (close?: TerminalClose) => void): TerminalSession
}

export type DesktopStatus = {
  readonly ok: boolean
  readonly running: boolean
  readonly control: boolean
  readonly lastInput: number
}

export type CuaStatus = {
  readonly ok: boolean
  readonly error: string | null
}

export type Account = {
  readonly tenant: string
  readonly email: string
  readonly name: string
  readonly role: string
  readonly portal: string
  readonly slot: number
}

export type WorkspaceStatus = {
  readonly connectors?: readonly { readonly name: string; readonly loginUrl?: string }[]
  readonly ready: boolean
  readonly account?: Account
  readonly busy: boolean
  readonly lastInput: number
  readonly agents: readonly AgentInfo[]
  readonly desktop: DesktopStatus
  readonly cua: CuaStatus
  readonly disk: { readonly usedBytes: number; readonly totalBytes: number }
}

export interface StatusApi {
  get(): Promise<WorkspaceStatus>
}

export interface SignInApi {
  terminal(agent: string, methodId: string): TerminalApi
}

export interface Loftd {
  readonly routines?: RoutinesApi
  readonly sessions: AcpChannel
  readonly files: FilesApi
  readonly desktop: DesktopApi
  readonly terminal: TerminalApi
  readonly signIn: SignInApi
  readonly status: StatusApi
}
