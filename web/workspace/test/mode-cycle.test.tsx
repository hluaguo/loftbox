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

function composerHarness(props: { current?: string; running?: boolean }) {
  const calls: { readonly id: string; readonly value: string }[] = []
  const [config, setConfig] = createSignal<readonly SessionConfigOption[]>([modeOption(props.current ?? "ask")])
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Composer
        agent="Loft"
        running={props.running ?? false}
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

test("Shift+Tab cycles the approval mode and the select shows it", async () => {
  const calls = composerHarness({ current: "ask" })
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  expect(modeTrigger().textContent).toContain("Ask first")
  const notCancelled = fireEvent.keyDown(box, { key: "Tab", shiftKey: true })
  expect(notCancelled).toBe(false)
  await waitFor(() => expect(modeTrigger().textContent).toContain("Auto edit"))
  expect(calls).toEqual([{ id: "mode", value: "auto" }])
})

test("Shift+Tab at the last mode wraps to the first", async () => {
  const calls = composerHarness({ current: "plan" })
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  fireEvent.keyDown(box, { key: "Tab", shiftKey: true })
  await waitFor(() => expect(modeTrigger().textContent).toContain("Ask first"))
  expect(calls).toEqual([{ id: "mode", value: "ask" }])
})

test("plain Tab still moves focus instead of cycling the mode", () => {
  const calls = composerHarness({ current: "ask" })
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  expect(fireEvent.keyDown(box, { key: "Tab" })).toBe(true)
  expect(calls).toEqual([])
  expect(modeTrigger().textContent).toContain("Ask first")
})

test("Shift+Tab cycles the mode while a turn runs", async () => {
  const calls = composerHarness({ current: "auto", running: true })
  const box = screen.getByRole("textbox", { name: "Message Loft" })
  fireEvent.keyDown(box, { key: "Tab", shiftKey: true })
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
