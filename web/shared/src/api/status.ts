import type { AuthMethod } from "@agentclientprotocol/sdk"
import { requestJson, type ApiOptions } from "./http.ts"
import type { Account, AgentInfo, StatusApi, WorkspaceStatus } from "./protocol.ts"

type ServerAgent = {
  readonly name: string
  readonly label: string
  readonly signIn?: string
  readonly ready?: boolean
  readonly connected?: boolean
  readonly default?: boolean
  readonly authMethods?: readonly AuthMethod[]
}

type ServerHealth = {
  readonly ok?: boolean
  readonly error?: string
}

type ServerAccount = {
  readonly tenant?: string
  readonly email?: string
  readonly name?: string
  readonly role?: string
  readonly portal?: string
  readonly slot?: number
}

type ServerStatus = {
  readonly connectors?: WorkspaceStatus["connectors"]
  readonly ready: boolean
  readonly account?: ServerAccount
  readonly busy: boolean
  readonly lastInput?: number
  readonly agents?: readonly ServerAgent[]
  readonly desktop?: { readonly running?: boolean; readonly control?: boolean; readonly lastInput?: number }
  readonly cua?: ServerHealth
  readonly disk?: { readonly usedBytes?: number; readonly totalBytes?: number }
}

function agentOf(agent: ServerAgent): AgentInfo {
  return {
    name: agent.name,
    label: agent.label,
    default: agent.default === true,
    signIn: agent.signIn,
    ready: agent.ready,
    connected: agent.connected,
    authMethods: agent.authMethods,
  }
}

function accountOf(account: ServerAccount | undefined): Account | undefined {
  if (!account || !account.email) return undefined
  return {
    tenant: account.tenant ?? "",
    email: account.email,
    name: account.name ?? "",
    role: account.role ?? "user",
    portal: account.portal ?? "",
    slot: account.slot ?? 0,
  }
}

export function mapStatus(body: ServerStatus): WorkspaceStatus {
  const running = body.desktop?.running === true
  return {
    ready: body.ready,
    connectors: body.connectors,
    account: accountOf(body.account),
    busy: body.busy,
    lastInput: body.lastInput ?? 0,
    agents: (body.agents ?? []).map(agentOf),
    desktop: {
      ok: running,
      running,
      control: body.desktop?.control === true,
      lastInput: body.desktop?.lastInput ?? 0,
    },
    cua: { ok: body.cua?.ok === true, error: body.cua?.error ?? null },
    disk: { usedBytes: body.disk?.usedBytes ?? 0, totalBytes: body.disk?.totalBytes ?? 0 },
  }
}

export function createStatusApi(options?: ApiOptions): StatusApi {
  return {
    async get() {
      const body = await requestJson<ServerStatus>("/status", {}, options)
      return mapStatus(body)
    },
  }
}
