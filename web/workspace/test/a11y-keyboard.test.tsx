import type { PermissionOption, ToolCallUpdate } from "@agentclientprotocol/sdk"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { type QuestionCardData, QuestionCard } from "../src/views/cards.tsx"
import { PermissionCard } from "../src/views/conversation.tsx"
import { MainTabs, TASK_TAB } from "../src/views/main-tabs.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { classList } from "./tokens.ts"

function noop(): void {
  return undefined
}

function controlSize(element: Element): number {
  for (const token of classList(element)) {
    const match = /^size-(\d+)$/.exec(token)
    if (match?.[1]) return Number(match[1]) * 4
  }
  return 0
}

const options: readonly PermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Don't allow", kind: "reject_once" },
]

const toolCall: ToolCallUpdate = { toolCallId: "call-1", title: "Delete the draft" }

const questions: QuestionCardData = {
  id: "chart",
  questions: [
    {
      id: "source",
      prompt: "Which sheet should I chart?",
      options: [{ label: "sales-q3.csv" }, { label: "sales-q4.csv", recommended: true }],
    },
  ],
}

function choices() {
  render(() => <QuestionCard data={questions} agent="Loft" status="pending" onSubmit={noop} />)
}

test("question choices are one radio group with a single tab stop", () => {
  choices()
  const group = screen.getByRole("radiogroup", { name: "Answer choices" })
  const radios = screen.getAllByRole("radio")
  expect(radios).toHaveLength(2)
  expect(group.contains(radios[0] ?? null)).toBe(true)
  expect(classList(group)).toContain("gap-1")
  expect(classList(group.parentElement)).toContain("gap-1")
  expect(radios.filter((radio) => radio.getAttribute("tabindex") !== "-1")).toHaveLength(1)
})

test("arrow keys move the chosen answer", async () => {
  choices()
  const radios = screen.getAllByRole("radio")
  radios[0]?.focus()
  fireEvent.keyDown(radios[0] as HTMLElement, { key: "ArrowDown" })
  await waitFor(() => expect(radios[1]?.getAttribute("aria-checked")).toBe("true"))
  expect(radios[0]?.getAttribute("aria-checked")).toBe("false")
  expect(radios[1]?.hasAttribute("data-checked")).toBe(true)
  expect(classList(radios[1])).toContain("data-checked:bg-accent-soft")
})

test("a file tab's close control joins the tab order and works without a mouse", () => {
  const closed: string[] = []
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={["q3-sales-summary.md"]}
        active={TASK_TAB}
        onActive={noop}
        onClose={(path) => closed.push(path)}
        onShowInFiles={noop}
        actions={<span />}
        task={<p>Task conversation</p>}
      />
    </LoftdContext>
  ))
  const strip = screen.getByRole("tablist", { name: "Open in this task" })
  const close = screen.getByRole("button", { name: "Close q3-sales-summary.md" })
  const tabbable = [...strip.querySelectorAll("button")].filter((button) => button.tabIndex >= 0)
  expect(tabbable.at(-1)).toBe(close)
  expect(controlSize(close), "the close control is at least 24 px").toBeGreaterThanOrEqual(24)
  expect(classList(close)).toContain("focus-visible:opacity-100")
  close.focus()
  expect(document.activeElement).toBe(close)
  fireEvent.click(close)
  expect(closed).toEqual(["q3-sales-summary.md"])
})

test("folding an approval on Escape puts focus on its Show control, and Show gives it back", async () => {
  render(() => <PermissionCard item={{ kind: "permission", key: "p-1", at: 0, requestId: "req-1", toolCall, options, answer: null, closed: null }} agent="Loft" onAnswer={noop} />)
  const allow = screen.getByRole("button", { name: "Allow" })
  allow.focus()
  fireEvent.keyDown(allow, { key: "Escape" })
  const show = await screen.findByRole("button", { name: "Show" })
  await waitFor(() => expect(document.activeElement).toBe(show))
  fireEvent.click(show)
  const back = await screen.findByRole("button", { name: "Allow" })
  await waitFor(() => expect(document.activeElement).toBe(back))
})

test("minimising a question puts focus on Expand, and Expand gives it back", async () => {
  choices()
  fireEvent.click(screen.getByRole("button", { name: "Minimize question" }))
  const expand = await screen.findByRole("button", { name: "Expand question" })
  await waitFor(() => expect(document.activeElement).toBe(expand))
  fireEvent.click(expand)
  const minimize = await screen.findByRole("button", { name: "Minimize question" })
  await waitFor(() => expect(document.activeElement).toBe(minimize))
})
