import type { StatusApi, WorkspaceStatus } from "@loftbox/shared/api"

export class FakeStatus implements StatusApi {
  control = false
  calls = 0
  unavailable = false

  async get(): Promise<WorkspaceStatus> {
    this.calls += 1
    if (this.unavailable) throw new Error("status is unavailable")
    return {
      ready: true,
      busy: false,
      lastInput: 0,
      agents: [],
      desktop: { ok: true, running: true, control: this.control, lastInput: 0 },
      cua: { ok: true, error: null },
      disk: { usedBytes: 0, totalBytes: 0 },
    }
  }
}
