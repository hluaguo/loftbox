import type { PlanEntry } from "@agentclientprotocol/sdk"
import { fireEvent, render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { applyUpdate, emptyView, endTurn, type SessionView } from "../src/state/workspace.ts"
import { Conversation, emptyDraft } from "../src/views/conversation.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { classList } from "./tokens.ts"

function noop(): void {
  return undefined
}

const steps: readonly PlanEntry[] = [
  { content: "Read the notes", priority: "medium", status: "completed" },
  { content: "Write the summary", priority: "medium", status: "in_progress" },
]

function planned(): SessionView {
  const view = { ...emptyView(), running: true }
  applyUpdate(view, { sessionUpdate: "plan", entries: [...steps] })
  return view
}

function conversation(view: SessionView) {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={view}
        agent="Loft"
        running={view.running}
        draft={emptyDraft}
        onDraft={noop}
        onSend={noop}
        onCancel={noop}
        onAnswer={noop}
        onConfigure={noop}
        onUnqueue={noop}
        onSendQueued={noop}
        onRetry={noop}
        onOpenFile={noop}
        onWatch={noop}
        awaitingApproval={false}
        commands={[]}
        takeover={false}
        onHandBack={noop}
        onTakeControl={noop}
      />
    </LoftdContext>
  ))
}

function planTrigger(): HTMLElement {
  return screen.getByRole("button", { name: /Step 2 of 2/ })
}

test("a finished turn expires the plan it left undecided", () => {
  const view = planned()
  expect(view.planExpired).toBe(false)
  endTurn(view, "finished")
  expect(view.plan).toHaveLength(2)
  expect(view.planExpired).toBe(true)
  expect(view.running).toBe(false)
})

test("a cancelled turn expires the plan too, and says the reply stopped", () => {
  const view = planned()
  endTurn(view, "cancelled")
  expect(view.planExpired).toBe(true)
  expect(view.items.at(-1)).toMatchObject({ kind: "stopped" })
})

test("a plan whose steps all finished is not marked ended", () => {
  const view = { ...emptyView(), running: true }
  applyUpdate(view, { sessionUpdate: "plan", entries: [{ content: "Write the summary", priority: "medium", status: "completed" }] })
  endTurn(view, "finished")
  expect(view.planExpired).toBe(false)
})

test("a new plan from the agent is actionable again", () => {
  const view = planned()
  endTurn(view, "finished")
  applyUpdate(view, { sessionUpdate: "plan", entries: [...steps] })
  expect(view.planExpired).toBe(false)
})

test("a running plan reads as a live step and offers its fill", async () => {
  conversation(planned())
  expect(planTrigger().textContent).toContain("Write the summary")
  expect(screen.queryByText("Ended")).toBeNull()
  expect(classList(planTrigger())).toContain("hover:bg-hover")
  fireEvent.click(planTrigger())
  expect(await screen.findByText("Read the notes")).toBeTruthy()
  expect(document.querySelector(".animate-pulse")).toBeNull()
  expect(document.querySelector(".bg-accent.rounded-full")).toBeTruthy()
})

test("an ended plan says so, keeps its text readable, and drops the live styling", async () => {
  const view = planned()
  endTurn(view, "finished")
  conversation(view)
  expect(screen.getByText("Ended")).toBeTruthy()
  expect(planTrigger().textContent).toContain("Write the summary")
  expect(classList(planTrigger())).not.toContain("hover:bg-hover")
  fireEvent.click(planTrigger())
  expect(await screen.findByText("Read the notes")).toBeTruthy()
  expect(document.querySelector(".animate-pulse")).toBeNull()
})
