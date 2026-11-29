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
}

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
}

export type ClientMessage =
  | { readonly type: "sessions.list" }
  | { readonly type: "session.new"; readonly agent: string; readonly title?: string }
  | { readonly type: "session.attach"; readonly id: string }
  | { readonly type: "prompt"; readonly id: string; readonly content: readonly ContentBlock[] }
  | { readonly type: "cancel"; readonly id: string }
  | { readonly type: "permission"; readonly id: string; readonly requestId: string; readonly optionId: string }
  | { readonly type: "config"; readonly id: string; readonly configId: string; readonly value: string }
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
    }
  | { readonly type: "update"; readonly id: string; readonly update: SessionUpdate }
  | {
      readonly type: "permission"
      readonly id: string
      readonly requestId: string
      readonly toolCall: ToolCallUpdate
      readonly options: readonly PermissionOption[]
    }
  | {
      readonly type: "turn"
      readonly id: string
      readonly status: TurnStatus
      readonly stopReason?: StopReason
      readonly error?: string
      readonly busy?: boolean
    }
  | { readonly type: "authenticated"; readonly agent: string; readonly methodId: string; readonly ok: boolean }
  | { readonly type: "elicitation"; readonly agent: string; readonly requestId: string; readonly message: string; readonly url: string }
  | { readonly type: "elicitation.done"; readonly agent: string; readonly requestId: string }
  | { readonly type: "vault"; readonly agent: string; readonly ok: boolean; readonly code?: string; readonly message?: string }
  | { readonly type: "error"; readonly id?: string; readonly agent?: string; readonly message: string }

export type ConnectionPhase = "connecting" | "live" | "reconnecting" | "offline"

export interface AcpChannel {
  send(message: ClientMessage): void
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
  subscribe(listener: () => void): () => void
  downloadUrl(path: string): string
  read(path: string): Promise<string>
  put(path: string, content: Blob | string): Promise<void>
  remove(path: string): Promise<void>
}

export interface DesktopApi {
  viewerUrl(control: boolean): string
}

export interface TerminalSession {
  readonly ready: Promise<void>
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
}

export interface TerminalApi {
  open(onData: (text: string) => void, onClose?: () => void): TerminalSession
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

export type WorkspaceStatus = {
  readonly ready: boolean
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

export type ConnectorState = "connected" | "available" | "connecting" | "needs-admin" | "requested"

export type Connector = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly state: ConnectorState
}

export interface ConnectorsApi {
  list(): Promise<readonly Connector[]>
  subscribe(listener: () => void): () => void
  connect(id: string): Promise<void>
  requestAccess(id: string): Promise<void>
}

export interface SignInApi {
  terminal(agent: string, methodId: string): TerminalApi
}

export interface Loftd {
  readonly sessions: AcpChannel
  readonly files: FilesApi
  readonly desktop: DesktopApi
  readonly terminal: TerminalApi
  readonly signIn: SignInApi
  readonly status: StatusApi
  readonly connectors: ConnectorsApi
}
