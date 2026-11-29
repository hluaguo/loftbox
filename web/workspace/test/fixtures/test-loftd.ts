import type { Loftd } from "@loftbox/shared/api"
import { createFakeDesktop } from "./fake-desktop.ts"
import { createFakeFiles } from "./fake-files.ts"
import { createScriptedChannel, type ScriptedChannelOptions } from "./scripted-channel.ts"
import { createFakeStatus } from "./fake-status.ts"
import { createFakeTerminal } from "./fake-terminal.ts"
import { createMemoryFs } from "./memory-fs.ts"

export function createTestLoftd(options?: ScriptedChannelOptions): Loftd {
  const fs = createMemoryFs()
  const desktop = createFakeDesktop()
  return {
    sessions: createScriptedChannel(fs, { ...options, desktop }),
    files: createFakeFiles(fs),
    desktop,
    terminal: createFakeTerminal(fs),
    signIn: { terminal: () => createFakeTerminal(fs) },
    status: createFakeStatus(),
  }
}
