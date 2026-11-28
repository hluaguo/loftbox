import type { AgentInfo, SessionSummary } from "@loftbox/shared/api"
import { fireEvent, render, screen } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { Sidebar } from "../src/views/sidebar.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

const UNDO_MS = 5000

function noop(): void {
  return undefined
}

const agents: readonly AgentInfo[] = [{ name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true }]

const session: SessionSummary = {
  id: "s-pricing",
  agent: "loft",
  title: "Competitor pricing",
  created: "2026-11-20T09:00:00.000Z",
  updated: "2026-11-20T09:05:00.000Z",
  busy: false,
}

function railHarness() {
  const [settled, setSettled] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Sidebar
        agents={agents}
        sessions={[session]}
        activeId={null}
        drafting={false}
        view={null}
        status={null}
        phase="live"
        statusOf={() => (settled() ? "settled" : busy() ? "working" : "idle")}
        needsYouReason={() => null}
        settled={() => settled()}
        onOpen={noop}
        onNew={noop}
        onSettle={() => setSettled(true)}
        onUnsettle={() => setSettled(false)}
        onOpenView={noop}
      />
    </LoftdContext>
  ))
  return {
    settled,
    setBusy: () => {
      setSettled(false)
      setBusy(true)
    },
  }
}

async function settleTask(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Task actions for Competitor pricing" }))
  await vi.advanceTimersByTimeAsync(0)
  fireEvent.click(screen.getByRole("menuitem", { name: /Settle task/ }))
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test("settling leaves an Undo in the row, and Undo reverts it", async () => {
  const rail = railHarness()
  await settleTask()
  expect(rail.settled()).toBe(true)
  expect(screen.getByText(/Moved to Settled/)).toBeTruthy()
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Undo" }))
  await vi.advanceTimersByTimeAsync(0)
  expect(rail.settled()).toBe(false)
  expect(screen.queryByText(/Moved to Settled/)).toBeNull()
  await vi.advanceTimersByTimeAsync(UNDO_MS)
  expect(screen.queryByText(/Moved to Settled/)).toBeNull()
  expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull()
})

test("five seconds after settling, the row files into Settled", async () => {
  const rail = railHarness()
  await settleTask()
  await vi.advanceTimersByTimeAsync(UNDO_MS - 1)
  expect(screen.getByText(/Moved to Settled/)).toBeTruthy()
  await vi.advanceTimersByTimeAsync(1)
  expect(screen.queryByText(/Moved to Settled/)).toBeNull()
  expect(rail.settled()).toBe(true)
  expect(screen.getByRole("button", { name: "Settled (1)" })).toBeTruthy()
})

test("a task that starts working again drops the pending Undo", async () => {
  const rail = railHarness()
  await settleTask()
  expect(screen.getByText(/Moved to Settled/)).toBeTruthy()
  rail.setBusy()
  await vi.advanceTimersByTimeAsync(0)
  expect(screen.queryByText(/Moved to Settled/)).toBeNull()
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  expect(screen.getByRole("region", { name: "Working" })).toBeTruthy()
})
