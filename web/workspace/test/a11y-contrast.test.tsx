import type { AgentInfo, SessionSummary } from "@loftbox/shared/api"
import { fireEvent, render, screen, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView } from "../src/state/workspace.ts"
import { Conversation, emptyDraft } from "../src/views/conversation.tsx"
import { Sidebar } from "../src/views/sidebar.tsx"
import { SidePane } from "../src/views/side-pane.tsx"
import { ToolsMenu } from "../src/views/tools-menu.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { classList, contrast, textInk } from "./tokens.ts"

const BODY_TARGET = 4.5

function noop(): void {
  return undefined
}

function fillsOnHover(element: Element): boolean {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (classList(node).includes("hover:bg-hover")) return true
  }
  return false
}

function expectReadsOnHover(element: Element, surface: string): void {
  expect(fillsOnHover(element), `${surface} is not inside a hover fill`).toBe(true)
  const ink = textInk(element)
  for (const mode of ["light", "dark"] as const) {
    expect(contrast(mode, ink, "hover"), `${surface} uses ${ink} on hover, ${mode}`).toBeGreaterThanOrEqual(BODY_TARGET)
  }
}

const agents: readonly AgentInfo[] = [
  { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true },
  { name: "claude", label: "Claude Code" },
]

const session: SessionSummary = {
  id: "session-1",
  agent: "claude",
  title: "Q3 sales summary",
  created: "2026-11-20T09:00:00.000Z",
  updated: "2026-11-20T09:05:00.000Z",
  busy: false,
}

test("the rail's secondary line reads on the row highlight", () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Sidebar
        agents={agents}
        sessions={[session]}
        activeId={null}
        drafting={false}
        status={null}
        phase="live"
        statusOf={() => "idle"}
        needsYouReason={() => null}
        settled={() => false}
        onOpen={noop}
        onNew={noop}
        onSettle={noop}
        onUnsettle={noop}
        onOpenView={noop}
      />
    </LoftdContext>
  ))
  expectReadsOnHover(screen.getByText("Claude Code"), "the rail's secondary line")
})

test("a skill's description reads on the menu highlight", async () => {
  render(() => <ToolsMenu commands={[{ name: "weekly-update", description: "Draft the weekly update" }]} onSkill={noop} />)
  fireEvent.click(screen.getByRole("button", { name: "Skills and connectors" }))
  expectReadsOnHover(await screen.findByText("Draft the weekly update"), "a skill description")
})

test("a delivered file's kind reads on the row highlight", async () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={{
          ...emptyView(),
          items: [
            { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
            {
              kind: "tool",
              key: "tool-1",
              at: 1,
              doneAt: 2,
              call: { toolCallId: "call-1", title: "Saving the report", kind: "edit", status: "completed", locations: [{ path: "q3-sales-summary.md" }] },
            },
          ],
        }}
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
  expectReadsOnHover(await screen.findByText("Markdown · Saved to your files"), "a delivered file's kind")
})

test("workspace file metadata reads against hover and the highlighted file row", async () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <SidePane tab="files" onTab={noop} onClose={noop} agent="Loft" agentBusy={false} highlightFile="q3-sales-summary.md" onOpenFile={noop} desktopWanted={false} desktopAttempt={0} desktopControl="watching" onTakeDesktop={noop} onHandBackDesktop={noop} onViewerControl={noop} />
    </LoftdContext>
  ))
  expectReadsOnHover(await screen.findByText("Folder"), "folder metadata")
  const row = (await screen.findByRole("button", { name: "Open q3-sales-summary.md" })).closest("li")
  if (!row) throw new Error("Expected a file row")
  expect(classList(row)).toContain("bg-accent-soft")
  const caption = within(row).getByText(/ · /)
  expectReadsOnHover(caption, "file metadata")
  for (const mode of ["light", "dark"] as const) {
    expect(contrast(mode, textInk(caption), "accent-soft")).toBeGreaterThanOrEqual(BODY_TARGET)
  }
})

test("quiet captions read on every resting layer", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const layer of ["canvas", "surface", "sunken", "raised"]) {
      expect(contrast(mode, "ink-subtle", layer), `ink-subtle on ${layer}, ${mode}`).toBeGreaterThanOrEqual(BODY_TARGET)
    }
  }
})

test("ink-subtle misses the body target on the highlight where ink-muted clears it", () => {
  expect(contrast("light", "ink-subtle", "hover")).toBeLessThan(BODY_TARGET)
  expect(contrast("light", "ink-subtle", "hover")).toBeCloseTo(4.43, 1)
  for (const mode of ["light", "dark"] as const) {
    expect(contrast(mode, "ink-muted", "hover"), `ink-muted on hover, ${mode}`).toBeGreaterThanOrEqual(BODY_TARGET)
  }
})
