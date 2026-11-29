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

const modelOption: SessionConfigOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "stub-openai-completions",
  options: [
    { value: "stub-openai-completions", name: "Loft Everyday", description: "General work" },
    { value: "claude-sonnet-4", name: "Claude Sonnet 4" },
  ],
}

function composerHarness() {
  const calls: { readonly id: string; readonly value: string }[] = []
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Composer
        agent="Loft"
        running={false}
        config={[modelOption]}
        usage={null}
        draft={draft()}
        onDraft={setDraft}
        onSend={noop}
        onCancel={noop}
        onConfigure={(id, value) => calls.push({ id, value })}
        commands={[]}
      />
    </LoftdContext>
  ))
  return calls
}

test("the model picker shows the admin's display name, not the model id", async () => {
  const calls = composerHarness()
  const trigger = screen.getByRole("combobox", { name: "Model" })
  expect(trigger.textContent).toContain("Loft Everyday")
  expect(trigger.textContent).not.toContain("stub-openai-completions")

  fireEvent.click(trigger)
  const options = await screen.findAllByRole("option")
  expect(options[0]?.textContent).toContain("Loft Everyday")
  expect(options[0]?.textContent).toContain("General work")
  expect(options[1]?.textContent).toContain("Claude Sonnet 4")

  fireEvent.click(options[1] as HTMLElement)
  await waitFor(() => expect(calls).toEqual([{ id: "model", value: "claude-sonnet-4" }]))
})
