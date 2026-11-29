import type { StatusApi } from "@loftbox/shared/api"

export const TEST_TENANT = "t_aaaaaaaaaaaaaaaa"

export function createFakeStatus(): StatusApi {
  return {
    get: async () => ({
      ready: true,
      busy: false,
      lastInput: 0,
      account: { tenant: TEST_TENANT, email: "loft@example.test", name: "Loft user", role: "user", portal: "https://portal.example.test", slot: 0 },
      agents: [
        { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true },
        { name: "claude", label: "Claude Code", default: false, signIn: "gateway", ready: true, connected: false },
        { name: "codex", label: "Codex", default: false, signIn: "gateway", ready: true, connected: false },
      ],
      desktop: { ok: true, running: true, control: false, lastInput: 0 },
      cua: { ok: true, error: null },
      disk: { usedBytes: 3.4 * 2 ** 30, totalBytes: 20 * 2 ** 30 },
    }),
  }
}
