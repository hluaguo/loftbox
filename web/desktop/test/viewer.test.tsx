import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { describe, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { FakeDesktops } from "./fake-rfb.ts"
import { FakeStatus } from "./fake-status.ts"

type Viewer = {
  readonly query?: string
  readonly retryBaseMs?: number
  readonly control?: boolean
  readonly unavailable?: boolean
}

function renderViewer(options: Viewer = {}) {
  const desktops = new FakeDesktops()
  const status = new FakeStatus()
  status.control = options.control ?? false
  status.unavailable = options.unavailable ?? false
  render(() => (
    <App rfb={desktops.connect} status={status} query={options.query ?? ""} retryBaseMs={options.retryBaseMs ?? 10} />
  ))
  return { desktops, status }
}

const line = () => screen.getByRole("status").textContent

describe("viewer", () => {
  test("connects to the desktop socket read-only when control is not asked for", async () => {
    const { desktops, status } = renderViewer()
    expect(desktops.urls).toEqual(["/desktop/ws"])
    expect(desktops.latest().viewOnly).toBe(true)
    expect(status.calls).toBe(0)
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
  })

  test("takes control when the URL asks for it and nobody holds the lock", async () => {
    const { desktops, status } = renderViewer({ query: "?control=1" })
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws?control=1"]))
    expect(status.calls).toBe(1)
    expect(desktops.latest().viewOnly).toBe(false)
  })

  test("says Connecting… until the desktop connects", async () => {
    const { desktops } = renderViewer()
    expect(line()).toBe("Connecting…")
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
  })

  test("a close shows Lost the connection and Reconnect takes a new socket", async () => {
    const { desktops } = renderViewer()
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
    desktops.latest().emit("disconnect")
    await waitFor(() => expect(line()).toBe("Lost the connection"))
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws", "/desktop/ws"]))
    expect(line()).toBe("Connecting…")
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
  })

  test("reconnects on its own after a close", async () => {
    const { desktops } = renderViewer()
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
    desktops.latest().emit("disconnect")
    await waitFor(() => expect(desktops.urls).toHaveLength(2))
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
  })

  test("a refused lock shows the takeover line and keeps the viewer read-only", async () => {
    const { desktops } = renderViewer({ query: "?control=1", control: true })
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws"]))
    expect(desktops.latest().viewOnly).toBe(true)
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Someone else is controlling this desktop"))
  })

  test("losing the lock on reconnect shows the takeover line and stops input", async () => {
    const { desktops, status } = renderViewer({ query: "?control=1" })
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws?control=1"]))
    expect(desktops.latest().viewOnly).toBe(false)
    desktops.latest().emit("connect")
    await waitFor(() => expect(line()).toBe("Connected"))
    desktops.latest().emit("disconnect")
    await waitFor(() => expect(line()).toBe("Lost the connection"))
    status.control = true
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws?control=1", "/desktop/ws"]))
    expect(desktops.latest().viewOnly).toBe(true)
    await waitFor(() => expect(line()).toBe("Someone else is controlling this desktop"))
  })

  test("waits for a lock verdict instead of taking control blind", async () => {
    const { desktops, status } = renderViewer({ query: "?control=1", unavailable: true })
    await waitFor(() => expect(status.calls).toBeGreaterThan(1))
    expect(desktops.urls).toEqual([])
    status.unavailable = false
    await waitFor(() => expect(desktops.urls).toEqual(["/desktop/ws?control=1"]))
  })
})
