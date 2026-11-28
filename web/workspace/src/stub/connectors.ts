import type { Connector, ConnectorsApi } from "@loftbox/shared/api"

export function createStubConnectors(options?: { delayScale?: number }): ConnectorsApi {
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms * (options?.delayScale ?? 1)))
  const listeners = new Set<() => void>()
  let connectors: Connector[] = [
    { id: "google-drive", name: "Google Drive", description: "Find and read your documents", state: "connected" },
    { id: "hubspot", name: "HubSpot", description: "Look up contacts, companies and deals", state: "available" },
    { id: "gmail", name: "Gmail", description: "Search and draft email", state: "available" },
    { id: "salesforce", name: "Salesforce", description: "Read accounts and opportunities", state: "needs-admin" },
  ]
  const set = (id: string, state: Connector["state"]) => {
    connectors = connectors.map((c) => (c.id === id ? { ...c, state } : c))
    for (const listener of listeners) listener()
  }
  return {
    list: async () => connectors,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async connect(id) {
      set(id, "connecting")
      await delay(1500)
      set(id, "connected")
    },
    async requestAccess(id) {
      set(id, "requested")
    },
  }
}
