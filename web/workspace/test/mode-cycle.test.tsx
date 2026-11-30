import type { SessionConfigOption } from "@agentclientprotocol/sdk"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import type { Draft } from "../src/views/conversation.tsx"
import { Composer, emptyDraft } from "../src/views/conversation.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

function modeOption(current: string): SessionConfigOption {
  return {
    id: "mode",
    name: "Approval",
    category: "mode",
    type: "select",
    currentValue: current,
    options: [
      { value: "ask", name: "Ask first" },
      { value: "auto", name: "Auto edit" },
      { value: "plan", name: "Plan first" },
    ],
  }
}

function composerHarness(current: string, running = false) {
  const calls: { readonly id: string; readonly value: string }[] = []
  const [config, setConfig] = createSignal<readonly SessionConfigOption[]>([modeOption(current)])
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Composer
        agent="Loft"
        running={running}
        config={config()}
        usage={null}
        draft={draft()}
        onDraft={setDraft}
        onSend={noop}
        onCancel={noop}
        onConfigure={(id, value) => {
          calls.push({ id, value })
          setConfig([modeOption(value)])
        }}
        commands={[]}
      />
    </LoftdContext>
  ))
  return calls
}

function modeTrigger(): HTMLElement {
  return screen.getByRole("combobox", { name: "Approval" })
}

test("Tab and Shift+Tab preserve ordinary focus navigation without changing approval", () => {
  const calls = composerHarness("ask")
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  expect(fireEvent.keyDown(box, { key: "Tab" })).toBe(true)
  expect(fireEvent.keyDown(box, { key: "Tab", shiftKey: true })).toBe(true)
  expect(modeTrigger().textContent).toContain("Ask first")
  expect(calls).toEqual([])
})

test("the explicit mode picker still works while a turn runs", async () => {
  const calls = composerHarness("auto", true)
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  expect(fireEvent.keyDown(box, { key: "Tab", shiftKey: true })).toBe(true)
  expect(calls).toEqual([])
  fireEvent.click(modeTrigger())
  fireEvent.click(await screen.findByRole("option", { name: "Plan first" }))
  await waitFor(() => expect(modeTrigger().textContent).toContain("Plan first"))
  expect(calls).toEqual([{ id: "mode", value: "plan" }])
})

test("a composer without a mode leaves Shift+Tab alone", () => {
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
        onSend={noop}
        onCancel={noop}
        onConfigure={noop}
        commands={[]}
      />
    </LoftdContext>
  ))
  expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Loft" }), { key: "Tab", shiftKey: true })).toBe(true)
})
