import type { Loftd } from "@loftbox/shared/api"
import { stubbed } from "@loftbox/shared/stub"
import { createStubConnectors } from "../../src/stub/connectors.ts"
import { createFakeDesktop } from "./fake-desktop.ts"
import { createFakeFiles } from "./fake-files.ts"
import { createScriptedChannel, type ScriptedChannelOptions } from "./scripted-channel.ts"
import { createFakeStatus } from "./fake-status.ts"
import { createFakeTerminal } from "./fake-terminal.ts"
import { createMemoryFs } from "./memory-fs.ts"

export function createTestLoftd(options?: ScriptedChannelOptions): Loftd {
  const fs = createMemoryFs()
  const desktop = createFakeDesktop()
  const connectors = createStubConnectors({ delayScale: options?.delayScale })
  return {
    sessions: stubbed(
      {
        id: "loftd.sessions",
        label: "Agent sessions: a scripted agent that answers every prompt the same way",
        replaceWith: "connectAcpSocket(workspaceSocketUrl(\"/acp/ws\"))",
      },
      createScriptedChannel(fs, { ...options, desktop, connectors }),
    ),
    files: stubbed(
      { id: "loftd.files", label: "Workspace files: an in-memory folder", replaceWith: "a FilesApi over GET/PUT/DELETE /files/*" },
      createFakeFiles(fs),
    ),
    desktop: stubbed(
      { id: "loftd.desktop", label: "Desktop: a static picture of a browser", replaceWith: "a DesktopApi returning /desktop/ (noVNC)" },
      desktop,
    ),
    terminal: stubbed(
      { id: "loftd.terminal", label: "Terminal: a few canned commands", replaceWith: "a TerminalApi over /terminal/ws" },
      createFakeTerminal(fs),
    ),
    signIn: stubbed(
      { id: "loftd.signIn", label: "Sign-in terminal: the canned terminal", replaceWith: "a SignInApi over /auth/<agent>/terminal" },
      { terminal: () => createFakeTerminal(fs) },
    ),
    status: stubbed(
      { id: "loftd.status", label: "Workspace status: fixed values", replaceWith: "a StatusApi over GET /status" },
      createFakeStatus(),
    ),
    connectors: stubbed(
      {
        id: "loftd.connectors",
        label: "Connectors: four sample apps, one blocked by the admin",
        replaceWith: "a ConnectorsApi over the portal's per-tenant connector policy (not designed in PRODUCT.md yet)",
      },
      connectors,
    ),
  }
}
