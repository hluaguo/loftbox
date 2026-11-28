import type { StatusApi } from "@loftbox/shared/api"

export function createStubStatus(): StatusApi {
  return {
    get: async () => ({
      ready: true,
      busy: false,
      desktop: { ok: true },
      disk: { usedBytes: 3.4 * 2 ** 30, totalBytes: 20 * 2 ** 30 },
    }),
  }
}
