import { render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView, type TimelineItem } from "../src/state/workspace.ts"
import { Conversation, emptyDraft } from "../src/views/conversation.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

const CAVEAT = "Some files changed in this reply may not be listed here."

function tool(key: string, kind: "read" | "edit" | "execute" | "move", status: TimelineItem extends never ? never : "completed" | "failed", paths: readonly string[] = []): TimelineItem {
  return {
    kind: "tool",
    key,
    at: 1,
    doneAt: 2,
    call: { toolCallId: key, title: key, kind, status, locations: paths.map((path) => ({ path })) },
  }
}

function reply(items: readonly TimelineItem[]) {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={{ ...emptyView(), items: [{ kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] }, ...items] }}
        agent="Loft"
        running={false}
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

test("a turn that writes one file lists it, with no caveat", async () => {
  reply([tool("Saving the report", "edit", "completed", ["q3-sales-summary.md"])])
  expect(await screen.findByRole("region", { name: "File from this reply" })).toBeTruthy()
  expect(screen.getByText("q3-sales-summary.md")).toBeTruthy()
  expect(screen.queryByText(CAVEAT)).toBeNull()
})

test("a turn that writes nothing shows no card", async () => {
  reply([tool("Reading the notes", "read", "completed", ["notes.md"])])
  expect(await screen.findByRole("button", { name: /Read 1 file/ })).toBeTruthy()
  expect(screen.queryByRole("region", { name: /from this reply|Changed in this reply/ })).toBeNull()
  expect(screen.queryByText(CAVEAT)).toBeNull()
})

test("a turn that ran a command says the listing may be incomplete", async () => {
  reply([tool("Saving the report", "edit", "completed", ["q3-sales-summary.md"]), tool("Running a script", "execute", "completed")])
  expect(await screen.findByRole("region", { name: "File from this reply" })).toBeTruthy()
  expect(screen.getByText(CAVEAT)).toBeTruthy()
})

test("a turn whose only write cannot be attributed still says so", async () => {
  reply([tool("Saved something", "edit", "completed"), tool("Moving it", "move", "completed")])
  expect(await screen.findByRole("region", { name: "Changed in this reply" })).toBeTruthy()
  expect(screen.getByText(CAVEAT)).toBeTruthy()
})

test("a failed write is not a changed file and raises no caveat on its own", async () => {
  reply([tool("Saving the report", "edit", "failed", ["q3-sales-summary.md"])])
  expect(await screen.findByRole("button", { name: /Updated 1 file/ })).toBeTruthy()
  expect(screen.queryByRole("region", { name: /from this reply|Changed in this reply/ })).toBeNull()
})
