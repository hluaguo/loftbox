import type { Loftd } from "@loftbox/shared/api"
import { stubbed } from "@loftbox/shared/stub"
import { createStubConnectors } from "./stub/connectors.ts"
import { createStubDesktop } from "./stub/desktop.ts"
import { createStubFiles } from "./stub/files.ts"
import { createStubSessions, type StubSessionsOptions } from "./stub/sessions.ts"
import { createStubStatus } from "./stub/status.ts"
import { createStubTerminal } from "./stub/terminal.ts"
import { createStubWorkspaceFs } from "./stub/workspace-fs.ts"

export function createLoftd(options?: StubSessionsOptions): Loftd {
  const fs = createStubWorkspaceFs()
  const desktop = createStubDesktop()
  const connectors = createStubConnectors({ delayScale: options?.delayScale })
  return {
    sessions: stubbed(
      {
        id: "loftd.sessions",
        label: "Agent sessions: a scripted agent that answers every prompt the same way",
        replaceWith: "connectAcpSocket(workspaceSocketUrl(\"/acp/ws\"))",
      },
      createStubSessions(fs, { ...options, desktop, connectors }),
    ),
    files: stubbed(
      { id: "loftd.files", label: "Workspace files: an in-memory folder", replaceWith: "a FilesApi over GET/PUT/DELETE /files/*" },
      createStubFiles(fs),
    ),
    desktop: stubbed(
      { id: "loftd.desktop", label: "Desktop: a static picture of a browser", replaceWith: "a DesktopApi returning /desktop/ (noVNC)" },
      desktop,
    ),
    terminal: stubbed(
      { id: "loftd.terminal", label: "Terminal: a few canned commands", replaceWith: "a TerminalApi over /terminal/ws" },
      createStubTerminal(fs),
    ),
    status: stubbed(
      { id: "loftd.status", label: "Workspace status: fixed values", replaceWith: "a StatusApi over GET /status" },
      createStubStatus(),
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
