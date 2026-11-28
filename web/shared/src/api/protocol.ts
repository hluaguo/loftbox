import type { ContentBlock, PermissionOption, SessionUpdate, StopReason, ToolCallUpdate } from "@agentclientprotocol/sdk"

export type AgentInfo = {
  readonly name: string
  readonly label: string
  readonly default: boolean
}

export type SessionSummary = {
  readonly id: string
  readonly agent: string
  readonly title: string
  readonly created: string
  readonly updated: string
  readonly busy: boolean
}

export type ClientMessage =
  | { readonly type: "sessions.list" }
  | { readonly type: "session.new"; readonly agent: string }
  | { readonly type: "session.attach"; readonly id: string }
  | { readonly type: "prompt"; readonly id: string; readonly content: readonly ContentBlock[] }
  | { readonly type: "cancel"; readonly id: string }
  | { readonly type: "permission"; readonly id: string; readonly requestId: string; readonly optionId: string }
  | { readonly type: "config"; readonly id: string; readonly configId: string; readonly value: string }

export type ServerMessage =
  | { readonly type: "agents"; readonly agents: readonly AgentInfo[] }
  | { readonly type: "sessions"; readonly sessions: readonly SessionSummary[] }
  | { readonly type: "update"; readonly id: string; readonly update: SessionUpdate }
  | {
      readonly type: "permission"
      readonly id: string
      readonly requestId: string
      readonly toolCall: ToolCallUpdate
      readonly options: readonly PermissionOption[]
    }
  | { readonly type: "turn"; readonly id: string; readonly stopReason: StopReason }
  | { readonly type: "error"; readonly id?: string; readonly message: string }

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
  write(data: string): void
  close(): void
}

export interface TerminalApi {
  open(onData: (text: string) => void): TerminalSession
}

export type WorkspaceStatus = {
  readonly ready: boolean
  readonly busy: boolean
  readonly desktop: { readonly ok: boolean; readonly control?: boolean }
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

export interface Loftd {
  readonly sessions: AcpChannel
  readonly files: FilesApi
  readonly desktop: DesktopApi
  readonly terminal: TerminalApi
  readonly status: StatusApi
  readonly connectors: ConnectorsApi
}
