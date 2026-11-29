import type { WorkspaceStatus } from "@loftbox/shared/api"
import { createRoot } from "solid-js"
import { expect, test, vi } from "vitest"
import { createViewerSession } from "../src/session.ts"
import { FakeDesktops } from "./fake-rfb.ts"
import { FakeStatus } from "./fake-status.ts"

test("manual reconnect cannot leave an automatic reconnect's RFB client untracked", async () => {
  vi.useFakeTimers()
  const desktops = new FakeDesktops()
  const status = await new FakeStatus().get()
  const automatic = Promise.withResolvers<WorkspaceStatus>()
  const manual = Promise.withResolvers<WorkspaceStatus>()
  let calls = 0
  const { session, dispose } = createRoot(cleanupRoot => ({
    session: createViewerSession({
      control: true,
      rfb: desktops.connect,
      status: { get: () => { calls += 1; return calls === 1 ? Promise.resolve(status) : calls === 2 ? automatic.promise : manual.promise } },
      socketUrl: control => control ? "/desktop/ws?control=1" : "/desktop/ws",
      retryBaseMs: 10,
    }),
    dispose: cleanupRoot,
  }))
  try {
    session.attach(document.createElement("div"))
    await Promise.resolve()
    await Promise.resolve()
    expect(desktops.opened).toHaveLength(1)
    desktops.latest().emit("connect")
    desktops.latest().emit("disconnect")
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).toBe(2)
    session.reconnect()
    expect(calls).toBe(3)
    manual.resolve(status)
    automatic.resolve(status)
    await Promise.resolve()
    await Promise.resolve()
    expect(desktops.opened).toHaveLength(2)
    expect(desktops.latest().closed).toBe(false)
  } finally {
    session.dispose()
    dispose()
    vi.useRealTimers()
  }
})
