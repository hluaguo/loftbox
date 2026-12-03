import { render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal, createStore } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { applyUpdate, emptyView, type SessionView } from "../src/state/workspace.ts"
import { Conversation, emptyDraft } from "../src/views/conversation.tsx"
import { RichText } from "../src/views/rich-text.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

function history(): SessionView {
  return {
    ...emptyView(),
    running: true,
    items: [
      { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
      {
        kind: "tool",
        key: "tool-1",
        at: 1,
        doneAt: 2,
        call: { toolCallId: "call-1", title: "Saving the report", kind: "edit", status: "completed", locations: [{ path: "report.md" }] },
      },
      { kind: "agent", key: "agent-1", at: 3, text: "The report is saved." },
    ],
  }
}

test("a new step, reply or message leaves the earlier transcript in place", async () => {
  const [view, setView] = createStore<SessionView>(history())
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
  const kept = [
    await screen.findByText("Write the report"),
    screen.getByText("The report is saved."),
    screen.getByRole("button", { name: "Open report.md" }),
  ]
  setView((draft) => {
    applyUpdate(draft, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Now compare prices" } })
  })
  await screen.findByText("Now compare prices")
  expect(await screen.findByText("Working…")).toBeTruthy()
  setView((draft) => {
    applyUpdate(draft, { sessionUpdate: "tool_call", toolCallId: "call-2", title: "Reading prices", kind: "read", status: "in_progress" })
  })
  await screen.findByText("Reading prices")
  expect(screen.queryByText("Working…")).toBeNull()
  setView((draft) => {
    applyUpdate(draft, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Northwind is cheaper." } })
  })
  await screen.findByText("Northwind is cheaper.")
  for (const element of kept) expect(element.isConnected, element.textContent ?? "").toBe(true)
})

test("streamed prose grows in place", async () => {
  const [source, setSource] = createSignal("First paragraph.\n\n- one\n- two")
  render(() => <RichText source={source()} />)
  const kept = [screen.getByText("First paragraph."), screen.getByText("one"), screen.getByText("two")]
  setSource("First paragraph.\n\n- one\n- two and a half\n- three\n\nLast paragraph.")
  await waitFor(() => expect(screen.getByText("Last paragraph.")).toBeTruthy())
  for (const element of kept) expect(element.isConnected).toBe(true)
  expect(kept[2]?.textContent).toBe("two and a half")
})

test("a streamed block can change shape and a replacement discards earlier paragraphs", async () => {
  const [source, setSource] = createSignal("# Original\n\n- First")
  render(() => <RichText source={source()} />)
  const heading = screen.getByRole("heading", { name: "Original" })
  expect(screen.getByRole("listitem").textContent).toBe("First")
  setSource("# Original\n\n- First\nPlain line\n")
  await waitFor(() => expect(screen.queryByRole("list")).toBeNull())
  setSource("# Original\n\n- First\nPlain line\n\n# Next")
  expect(await screen.findByRole("heading", { name: "Next" })).toBeTruthy()
  expect(heading.isConnected).toBe(true)
  setSource("Replacement")
  expect(await screen.findByText("Replacement")).toBeTruthy()
  expect(screen.queryByRole("heading")).toBeNull()
})
