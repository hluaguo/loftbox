import { requestJson, type FetchLike } from "@loftbox/shared/api"

export type Provider = {
  readonly name: string
  readonly preset: string
}

export type WorkspaceState = "stopped" | "queued" | "starting" | "running" | "failed"

export type WorkspaceView = {
  readonly state: WorkspaceState
  readonly enterUrl?: string
  readonly reason?: string
  readonly queuePosition?: number
}

export type PortalApi = {
  loadProviders(): Promise<readonly Provider[]>
  wakeWorkspace(): Promise<WorkspaceView>
  loadWorkspace(): Promise<WorkspaceView>
}

export function createPortalApi(fetcher?: FetchLike): PortalApi {
  const options = { fetch: fetcher }
  return {
    loadProviders: () => requestJson<readonly Provider[]>("/api/providers", {}, options),
    wakeWorkspace: () => requestJson<WorkspaceView>("/api/wake", { method: "POST" }, options),
    loadWorkspace: () => requestJson<WorkspaceView>("/api/workspace", {}, options),
  }
}

export const portalApi = createPortalApi()
