import { fireEvent, render, screen } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView } from "../src/state/workspace.ts"
import { Connectors } from "../src/views/connectors.tsx"
import { Conversation, emptyDraft, Welcome } from "../src/views/conversation.tsx"
import { MainTabs, TASK_TAB, VIEW_TAB } from "../src/views/main-tabs.tsx"
import { RichText } from "../src/views/rich-text.tsx"
import { Settings } from "../src/views/settings.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

type Heading = { readonly level: number; readonly text: string }

function headings(): readonly Heading[] {
  return screen.queryAllByRole("heading").map((element) => ({ level: Number(element.tagName.slice(1)), text: (element.textContent ?? "").trim() }))
}

function expectOnePageHeading(text: string): void {
  const page = headings().filter((heading) => heading.level === 1)
  expect(page, `h1 headings ${JSON.stringify(page)} on ${text}`).toEqual([{ level: 1, text }])
}

function renderView(props: { active: string; task?: () => unknown; view?: { readonly label: string; readonly body: () => unknown } }) {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={[]}
        active={props.active}
        onActive={noop}
        onClose={noop}
        onShowInFiles={noop}
        actions={<span />}
        task={
          (props.task?.() as never) ?? (
            <Conversation
              view={emptyView()}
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
          )
        }
        view={props.view === undefined ? undefined : { label: props.view.label, body: props.view.body() as never }}
      />
    </LoftdContext>
  ))
}

test("the home screen has one page heading, not the header's copy of the task title", () => {
  renderView({
    active: TASK_TAB,
    task: () => <Welcome agent="Loft" commands={[]} draft={emptyDraft} onDraft={noop} onSend={noop} />,
  })
  expectOnePageHeading("What should we work on?")
})

test("Settings has one page heading inside the task header", () => {
  renderView({
    active: VIEW_TAB,
    view: {
      label: "Settings",
      body: () => (
        <Settings agents={[]} signIn={{}} vaults={{}} prompts={[]} agent={null} onSignInAgain={noop} onMethod={noop} onTerminal={noop} onAnswer={noop} />
      ),
    },
  })
  expectOnePageHeading("Settings")
})

test("Connectors has one page heading inside the task header", async () => {
  renderView({ active: VIEW_TAB, view: { label: "Connectors", body: () => <Connectors /> } })
  await screen.findByRole("heading", { name: "Connectors" })
  expectOnePageHeading("Connectors")
})

test("an open task names itself in its tab, not in a second heading", () => {
  renderView({ active: TASK_TAB })
  expect(headings().filter((heading) => heading.level === 1)).toEqual([])
  expect(screen.getByRole("tab", { name: /Q3 sales summary/ })).toBeTruthy()
})

test("Markdown keeps the depth of its own headings", () => {
  render(() => <RichText source={"# Report\n\n## Costs\n\n### Per team"} />)
  expect(headings()).toEqual([
    { level: 2, text: "Report" },
    { level: 3, text: "Costs" },
    { level: 4, text: "Per team" },
  ])
})

test("a turn with deliverables and Markdown never skips a heading level", async () => {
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
            { kind: "agent", key: "agent-1", at: 3, text: "# Summary\n\nRevenue grew." },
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
  await screen.findByText("File from this reply")
  const list = headings()
  expect(list[0]?.level).toBeLessThanOrEqual(2)
  for (const [index, heading] of list.entries()) {
    const previous = list[index - 1]?.level ?? 1
    expect(heading.level - previous, `"${heading.text}" follows a level ${previous} heading`).toBeLessThanOrEqual(1)
  }
  expect(list.map((heading) => heading.text)).toContain("Summary")
})

function mainRegionHarness() {
  const [active, setActive] = createSignal(TASK_TAB)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={["q3-sales-summary.md"]}
        active={active()}
        onActive={setActive}
        onClose={noop}
        onShowInFiles={noop}
        actions={<span />}
        task={<p>Task conversation</p>}
        view={{ label: "Settings", body: <p>Settings panel</p> }}
      />
    </LoftdContext>
  ))
}

test("the main region is named by the active tab and renamed when the tab changes", async () => {
  mainRegionHarness()
  expect(await screen.findByRole("main", { name: "Q3 sales summary" })).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: /q3-sales-summary\.md/ }))
  expect(await screen.findByRole("main", { name: /q3-sales-summary\.md/ })).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }))
  expect(await screen.findByRole("main", { name: "Settings" })).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: /Q3 sales summary/ }))
  expect(await screen.findByRole("main", { name: "Q3 sales summary" })).toBeTruthy()
})
