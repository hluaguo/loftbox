import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { afterEach, expect, test, vi } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import type { Draft } from "../src/views/conversation.tsx"
import { Composer, emptyDraft } from "../src/views/conversation.tsx"
import type { Prompt } from "../src/state/workspace.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

function stubPointer(hoverNone: boolean): void {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("hover: none") ? hoverNone : false,
        media: query,
        onchange: null,
        addListener: noop,
        removeListener: noop,
        addEventListener: noop,
        removeEventListener: noop,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  )
}

function composerHarness() {
  const sent: Prompt[] = []
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Composer
        agent="Loft"
        running={false}
        config={[]}
        usage={null}
        draft={draft()}
        onDraft={setDraft}
        onSend={(prompt) => sent.push(prompt)}
        onCancel={noop}
        onConfigure={noop}
        commands={[]}
      />
    </LoftdContext>
  ))
  return sent
}

function composer(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Message Loft" }) as HTMLTextAreaElement
}

async function type(text: string): Promise<void> {
  fireEvent.input(composer(), { target: { value: text } })
  await waitFor(() => expect(composer().value).toBe(text))
}

afterEach(() => {
  vi.restoreAllMocks()
})

test("Enter sends where the pointer is fine", async () => {
  stubPointer(false)
  const sent = composerHarness()
  await type("Send with Enter")
  expect(fireEvent.keyDown(composer(), { key: "Enter" })).toBe(false)
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.text).toBe("Send with Enter")
})

test("Enter on a touch screen keeps the newline, and the button still sends", async () => {
  stubPointer(true)
  const sent = composerHarness()
  await type("Two lines")
  expect(fireEvent.keyDown(composer(), { key: "Enter" })).toBe(true)
  expect(sent).toHaveLength(0)
  expect(composer().value).toBe("Two lines")
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.text).toBe("Two lines")
})
