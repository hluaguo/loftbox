import type { Loftd } from "@loftbox/shared/api"
import { connectAcpSocket, createDesktopApi, createFilesApi, createSignInApi, createStatusApi, createTerminalApi, workspaceSocketUrl } from "@loftbox/shared/api"
import { stubbed } from "@loftbox/shared/stub"
import { createStubConnectors } from "./stub/connectors.ts"

export function createLiveLoftd(): Loftd {
  return {
    sessions: connectAcpSocket(workspaceSocketUrl("/acp/ws")),
    files: createFilesApi(),
    desktop: createDesktopApi(),
    terminal: createTerminalApi(),
    signIn: createSignInApi(),
    status: createStatusApi(),
    connectors: stubbed(
      {
        id: "loftd.connectors",
        label: "Connectors: four sample apps, one blocked by the admin",
        replaceWith: "a ConnectorsApi over the portal's per-tenant connector policy (not designed in PRODUCT.md yet)",
      },
      createStubConnectors(),
    ),
  }
}
