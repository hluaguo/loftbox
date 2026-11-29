import type { AgentInfo, AcpChannel, ClientMessage, ConnectionPhase, ServerMessage, SessionSummary } from "@loftbox/shared/api"
import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { createRoot, flush } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { needsYouReason, statusOf, createWorkspace, type Workspace } from "../src/state/workspace.ts"
import { Sidebar } from "../src/views/sidebar.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

class FakeChannel implements AcpChannel {
  readonly sent: ClientMessage[] = []
  private listeners: ((message: ServerMessage) => void)[] = []
  private phaseListeners = new Set<(phase: ConnectionPhase) => void>()

  send(message: ClientMessage): void {
    this.sent.push(message)
  }

  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter((current) => current !== listener)
    }
  }

  onPhase = (listener: (phase: ConnectionPhase) => void): (() => void) => {
    this.phaseListeners.add(listener)
    return () => this.phaseListeners.delete(listener)
  }

  close(): void {
    this.listeners = []
  }

  deliver(message: ServerMessage): void {
    for (const listener of this.listeners) listener(message)
  }

  setPhase(phase: ConnectionPhase): void {
    for (const listener of this.phaseListeners) listener(phase)
  }
}

const AGENTS: readonly AgentInfo[] = [{ name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true }]

const PENDING: SessionSummary = {
  id: "s-approval",
  agent: "loft",
  title: "Say hello in one short sentence",
  created: "2026-11-29T11:00:00.000Z",
  updated: "2026-11-29T11:00:10.000Z",
  busy: true,
  pendingPermission: { requestId: "p1", title: "Save notes.md" },
}

function noop(): void {
  return undefined
}

function taskRow(scope: HTMLElement, pattern: RegExp): HTMLElement {
  const [row] = within(scope)
    .queryAllByRole("button", { name: pattern })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
  if (!row) throw new Error(`No task row matched ${String(pattern)}`)
  return row
}

function mountRail(): { readonly channel: FakeChannel; readonly workspace: Workspace; readonly dispose: () => void } {
  const channel = new FakeChannel()
  const created = createRoot((stop) => ({ workspace: createWorkspace(channel), stop }))
  const { workspace } = created
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Sidebar
        agents={AGENTS}
        sessions={workspace.state.sessions}
        activeId={workspace.state.activeId}
        drafting={false}
        view={null}
        status={null}
        phase={workspace.state.phase}
        statusOf={(session) => statusOf(workspace.state, session)}
        needsYouReason={(session) => needsYouReason(workspace.state, session)}
        settled={(session) => workspace.state.settled[session.id] === true}
        onOpen={noop}
        onNew={noop}
        onSettle={noop}
        onUnsettle={noop}
        onOpenView={noop}
      />
    </LoftdContext>
  ))
  return { channel, workspace, dispose: created.stop }
}

test("a listed pending permission puts the task under Needs you before any attach", async () => {
  const rail = mountRail()
  expect(rail.channel.sent).toEqual([{ type: "sessions.list" }])

  rail.channel.deliver({ type: "sessions", sessions: [PENDING] })
  await flush()

  const needsYou = await screen.findByRole("region", { name: "Needs you" })
  const row = taskRow(needsYou, /Say hello in one short sentence/)
  expect(within(row).getByText("Approval needed")).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Working" })).toBeNull()
  expect(rail.channel.sent.some((message) => message.type === "session.attach")).toBe(false)

  rail.channel.deliver({ type: "sessions", sessions: [{ ...PENDING, pendingPermission: undefined }] })
  await flush()

  const working = await screen.findByRole("region", { name: "Working" })
  expect(taskRow(working, /Say hello in one short sentence/)).toBeTruthy()
  expect(screen.queryByText("Approval needed")).toBeNull()
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull()

  rail.dispose()
})

test("a dropped connection drops the listed approval and keeps the unknown-outcome rule", async () => {
  const rail = mountRail()
  rail.channel.deliver({ type: "sessions", sessions: [PENDING] })
  await flush()
  expect(await screen.findByText("Approval needed")).toBeTruthy()

  rail.channel.setPhase("reconnecting")
  await waitFor(() => expect(screen.queryByText("Approval needed")).toBeNull())

  const needsYou = screen.getByRole("region", { name: "Needs you" })
  const row = taskRow(needsYou, /Say hello in one short sentence/)
  expect(within(row).getByText("Lost the workspace connection mid-turn.")).toBeTruthy()

  rail.dispose()
})
