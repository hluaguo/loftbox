import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView, type TimelineItem, type Prompt } from "../src/state/workspace.ts"
import { Conversation, type Draft, emptyDraft } from "../src/views/conversation.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

const items: readonly TimelineItem[] = [
  { kind: "user", key: "user-1", at: 0, text: "Find the needle", attachments: [] },
  { kind: "agent", key: "agent-1", at: 1, text: "The first needle is here." },
  { kind: "agent", key: "agent-2", at: 2, text: "Another needle, and a third NEEDLE." },
]

function conversation(onSend: (prompt: Prompt) => void = noop) {
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={{ ...emptyView(), items: [...items] }}
        agent="Loft"
        running={false}
        draft={draft()}
        onDraft={setDraft}
        onSend={onSend}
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

function composer(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Message Loft" }) as HTMLTextAreaElement
}

function marked(): readonly (string | null)[] {
  return [...document.querySelectorAll("[data-find-hit]")].map((element) => element.textContent)
}

function findInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Find in this task" }) as HTMLInputElement
}

async function openFind(query: string): Promise<HTMLInputElement> {
  composer().focus()
  fireEvent.keyDown(composer(), { key: "f", ctrlKey: true })
  const input = await screen.findByRole("textbox", { name: "Find in this task" })
  fireEvent.input(input, { target: { value: query } })
  return findInput()
}

test("mod+F opens a find bar that counts the matches in the rendered transcript", async () => {
  conversation()
  composer().focus()
  expect(fireEvent.keyDown(composer(), { key: "f", ctrlKey: true })).toBe(false)
  const input = await screen.findByRole("textbox", { name: "Find in this task" })
  expect(document.activeElement).toBe(input)
  fireEvent.input(input, { target: { value: "needle" } })
  await waitFor(() => expect(screen.getByText("1 of 3")).toBeTruthy())
  expect(document.querySelectorAll("[data-find-hit]")).toHaveLength(1)
  fireEvent.input(input, { target: { value: "zebra" } })
  await waitFor(() => expect(screen.getByText("No matches")).toBeTruthy())
  expect(document.querySelectorAll("[data-find-hit]")).toHaveLength(0)
})

test("Enter steps forward and Shift+Enter steps back, wrapping at both ends", async () => {
  conversation()
  const input = await openFind("needle")
  await waitFor(() => expect(screen.getByText("1 of 3")).toBeTruthy())
  expect(marked()).toEqual(["Find the needle"])
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false)
  await waitFor(() => expect(screen.getByText("2 of 3")).toBeTruthy())
  expect(marked()).toEqual(["The first needle is here."])
  fireEvent.keyDown(input, { key: "Enter" })
  await waitFor(() => expect(screen.getByText("3 of 3")).toBeTruthy())
  fireEvent.keyDown(input, { key: "Enter" })
  await waitFor(() => expect(screen.getByText("1 of 3")).toBeTruthy())
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true })
  await waitFor(() => expect(screen.getByText("3 of 3")).toBeTruthy())
})

test("Escape closes the bar and puts focus back where it was", async () => {
  conversation()
  const input = await openFind("needle")
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false)
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Find in this task" })).toBeNull())
  expect(document.activeElement).toBe(composer())
  expect(document.querySelectorAll("[data-find-hit]")).toHaveLength(0)
  expect(fireEvent.keyDown(composer(), { key: "Escape" })).toBe(true)
})

test("the find bar does not take Enter from the composer once it is closed", async () => {
  const sent: Prompt[] = []
  conversation((prompt) => sent.push(prompt))
  const input = await openFind("needle")
  fireEvent.keyDown(input, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Find in this task" })).toBeNull())
  fireEvent.input(composer(), { target: { value: "Send this" } })
  await waitFor(() => expect(composer().value).toBe("Send this"))
  fireEvent.keyDown(composer(), { key: "Enter" })
  expect(sent).toHaveLength(1)
  expect(sent[0]?.text).toBe("Send this")
})
