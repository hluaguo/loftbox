import type { PermissionOption, PlanEntry, ToolCall, ToolKind } from "@agentclientprotocol/sdk"
import type { AgentInfo, SessionSummary } from "@loftbox/shared/api"
import { ClipboardContext } from "@loftbox/shared/ui/clipboard"
import type { JSX } from "@solidjs/web"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createAgent } from "@ui-sdk/solid/agent"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView, type SessionView, type TimelineItem } from "../src/state/workspace.ts"
import { WorkBlock, type WorkItem } from "../src/views/activity.tsx"
import { LimitNotice, ScopePopover } from "../src/views/cards.tsx"
import { Composer, Conversation, emptyDraft, PermissionCard, UserMessage, Welcome } from "../src/views/conversation.tsx"
import { FilePreview } from "../src/views/file-preview.tsx"
import { Sidebar } from "../src/views/sidebar.tsx"
import { ToolsMenu } from "../src/views/tools-menu.tsx"
import { createFakeClipboard } from "./fixtures/fake-clipboard.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

const agent = createAgent()

function classes(element: Element | null | undefined): readonly string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
}

function noop(): void {
  return undefined
}

function mount(children: () => JSX.Element) {
  return render(() => <LoftdContext value={createTestLoftd({ delayScale: 0 })}>{children()}</LoftdContext>)
}

function toolItem(title: string, kind: ToolKind, status: ToolCall["status"], content?: ToolCall["content"]): WorkItem {
  const settled = status === "completed" || status === "failed"
  return {
    kind: "tool",
    key: `${title}-${kind}`,
    at: 0,
    doneAt: settled ? 0 : null,
    call: { toolCallId: `${title}-${kind}`, title, kind, status, content },
  }
}

const options: readonly PermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Don't allow", kind: "reject_once" },
]

function permissionItem(): Extract<TimelineItem, { kind: "permission" }> {
  return {
    kind: "permission",
    key: "permission-1",
    at: 0,
    requestId: "request-1",
    toolCall: { toolCallId: "call-1", title: "Save report.md", locations: [{ path: "reports/q3.md" }] },
    options,
    answer: null,
    closed: null,
  }
}

const plan: readonly PlanEntry[] = [
  { content: "Read the notes", priority: "medium", status: "completed" },
  { content: "Write the summary", priority: "medium", status: "in_progress" },
]

function conversation(view: SessionView) {
  return mount(() => (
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
  ))
}

const session: SessionSummary = {
  id: "s-pricing",
  agent: "loft",
  title: "Competitor pricing",
  created: "2026-11-20T09:00:00.000Z",
  updated: "2026-11-20T09:05:00.000Z",
  busy: false,
}

const agents: readonly AgentInfo[] = [{ name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true }]

function sidebar(settled: boolean) {
  return mount(() => (
    <Sidebar
      agents={agents}
      sessions={[session]}
      activeId={null}
      drafting={false}
      status={null}
      phase="live"
      statusOf={() => (settled ? "settled" : "idle")}
      needsYouReason={() => null}
      settled={() => settled}
      onOpen={noop}
      onNew={noop}
      onSettle={noop}
      onUnsettle={noop}
      onOpenView={noop}
    />
  ))
}

function composer(commands: readonly { name: string; description: string }[] = []) {
  return mount(() => (
    <Composer
      agent="Loft"
      running={false}
      config={[]}
      usage={null}
      draft={emptyDraft}
      onDraft={noop}
      onSend={noop}
      onCancel={noop}
      onConfigure={noop}
      commands={commands}
    />
  ))
}

function panelOf(element: Element | null): HTMLElement {
  const panel = element?.closest(".fixed")
  if (!(panel instanceof HTMLElement)) throw new Error("no overlay panel around the element")
  return panel
}

function collapsiblePanel(trigger: Element): HTMLElement {
  const panel = trigger.closest('[data-slot="collapsible"]')?.querySelector('[data-slot="collapsible-panel"]')
  if (!(panel instanceof HTMLElement)) throw new Error("no collapsible panel under the trigger")
  return panel
}

async function narrowWorkspace(): Promise<void> {
  setViewportWidth(500)
  mount(() => <App />)
  window.dispatchEvent(new Event("resize"))
  await screen.findByRole("heading", { name: "What should we work on?" })
}

test("an agent still finds and names every workspace control", async () => {
  mount(() => <App />)
  await screen.findByText("Q3 sales summary")
  fireEvent.click(screen.getByRole("button", { name: "Show desktop and files" }))
  await screen.findByRole("tablist", { name: "Workspace" })
  const components = agent.snapshot().filter((entry) => !entry.offPage && entry.component !== "more")
  for (const entry of components) {
    expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy()
  }
  const labels = components.map((entry) => entry.label)
  expect(labels.length, "controls should have unique accessible names").toBe(new Set(labels).size)
  expect(labels).toContain("Message Loft")
  expect(labels).toContain("Workspace details")
  expect(labels).toContain("Close panel")
})

test("the narrow side sheet and tasks drawer carry the governed dialog motion", async () => {
  await narrowWorkspace()
  fireEvent.click(await screen.findByRole("button", { name: "Show desktop and files" }))
  const sheet = panelOf(await screen.findByRole("button", { name: "Close panel" }))
  expect(classes(sheet)).toContain("ui-sheet-end")
  expect(classes(document.querySelector(".bg-scrim"))).toContain("ui-dialog-backdrop")
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(document.querySelector(".bg-scrim:not([hidden])")).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "Show tasks" }))
  const drawer = panelOf(await screen.findByRole("navigation", { name: "Tasks" }))
  expect(classes(drawer)).toContain("ui-drawer-start")
  expect(classes(document.querySelector(".bg-scrim"))).toContain("ui-dialog-backdrop")
})

test("live work has one spinner while running and holds steady while waiting or done", async () => {
  const startedAt = Date.now()
  const items = [toolItem("Reading notes", "read", "in_progress")]
  const running = mount(() => <WorkBlock items={items} live agent="Loft" startedAt={startedAt} />)
  expect(screen.getByText(/Working…/)).toBeTruthy()
  expect(document.querySelector(".animate-spin")).toBeTruthy()
  expect(document.querySelector(".ui-shimmer-text")).toBeNull()
  running.unmount()

  const waiting = mount(() => <WorkBlock items={items} live waiting agent="Loft" startedAt={startedAt} />)
  expect(screen.getByText(/Waiting for you…/)).toBeTruthy()
  expect(document.querySelector(".ui-shimmer-text")).toBeNull()
  waiting.unmount()

  mount(() => <WorkBlock items={[toolItem("Reading notes", "read", "completed")]} live={false} agent="Loft" startedAt={startedAt} />)
  expect(document.querySelector(".ui-shimmer-text")).toBeNull()
})

test("a pending approval arrives with a short entrance and stationary state, then settles", async () => {
  const answered: string[] = []
  const card = mount(() => <PermissionCard item={permissionItem()} agent="Loft" onAnswer={(optionId) => answered.push(optionId)} />)
  const region = screen.getByRole("region", { name: "Approval needed" })
  expect(classes(region)).not.toContain("ui-hairline-beam")
  expect(screen.getByText("Waiting for your approval")).toBeTruthy()
  expect(classes(region)).toContain("ui-enter")
  fireEvent.keyDown(screen.getByRole("button", { name: "Allow" }), { key: "Escape" })
  await screen.findByRole("button", { name: "Show" })
  expect(answered).toHaveLength(0)
  expect(document.querySelector(".ui-hairline-beam")).toBeNull()
  card.unmount()

  mount(() => <PermissionCard item={{ ...permissionItem(), answer: "allow" }} agent="Loft" onAnswer={noop} />)
  expect(screen.queryByRole("region", { name: "Approval needed" })).toBeNull()
  expect(document.querySelector(".ui-hairline-beam")).toBeNull()
})

test("the file dropzone beams the hairline only while a file is dragged over it", () => {
  composer()
  const dropzone = document.querySelector('[data-slot="file-input-dropzone"]')
  expect(classes(dropzone)).toContain("data-dragging:border-accent")
  expect(classes(dropzone)).toContain("group/drop")
  const beam = dropzone?.querySelector(".ui-drag-beam")
  expect(classes(beam)).toContain("group-data-dragging/drop:visible")
})

test("every collapsible panel carries the governed height transition", async () => {
  const detailed = toolItem("Reading notes", "read", "in_progress", [{ type: "content", content: { type: "text", text: "notes body" } }])
  const work = mount(() => <WorkBlock items={[detailed]} live agent="Loft" startedAt={Date.now()} />)
  const stepTrigger = screen.getByRole("button", { name: "Reading notes, show details" })
  fireEvent.click(stepTrigger)
  await waitFor(() => expect(classes(collapsiblePanel(stepTrigger))).toContain("ui-collapsible-panel"))
  work.unmount()

  const chat = conversation({ ...emptyView(), plan: [...plan] })
  const planTrigger = screen.getByRole("button", { name: /Step 2 of 2/ })
  fireEvent.click(planTrigger)
  await waitFor(() => expect(classes(collapsiblePanel(planTrigger))).toContain("ui-collapsible-panel"))
  chat.unmount()

  const rail = sidebar(true)
  const settledTrigger = screen.getByRole("button", { name: "Settled (1)" })
  fireEvent.click(settledTrigger)
  await waitFor(() => expect(classes(collapsiblePanel(settledTrigger))).toContain("ui-collapsible-panel"))
  rail.unmount()

  mount(() => <LimitNotice line="Your workspace reached its spending limit." details="budget exceeded" />)
  fireEvent.click(screen.getByRole("button", { name: "Details" }))
  const pre = await screen.findByText("budget exceeded")
  expect(classes(pre.closest('[data-slot="collapsible-panel"]'))).toContain("ui-collapsible-panel")
})

test("the scope, workspace and skills popovers share one origin-aware motion", async () => {
  const scope = mount(() => <ScopePopover />)
  fireEvent.click(screen.getByRole("button", { name: "Your workspace only" }))
  const scopeContent = (await screen.findByText(/Works only inside your workspace files/)).closest('[data-slot="popover-content"]')
  expect(classes(scopeContent)).toContain("ui-popover-motion")
  scope.unmount()

  const rail = sidebar(false)
  fireEvent.click(screen.getByRole("button", { name: "Workspace details" }))
  await waitFor(() => expect(classes(document.querySelector('[data-slot="popover-content"]'))).toContain("ui-popover-motion"))
  rail.unmount()

  mount(() => <ToolsMenu commands={[{ name: "weekly-update", description: "Draft the weekly update" }]} onSkill={noop} />)
  fireEvent.click(screen.getByRole("button", { name: "Skills and connectors" }))
  const skillsContent = (await screen.findByText("Draft the weekly update")).closest('[data-slot="popover-content"]')
  expect(classes(skillsContent)).toContain("ui-popover-motion")
})

test("the touch-invisible affordances stay visible without hover", async () => {
  conversation({
    ...emptyView(),
    items: [
      { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
      {
        kind: "tool",
        key: "saving",
        at: 1,
        doneAt: 2,
        call: { toolCallId: "saving", title: "Saving the report", kind: "edit", status: "completed", locations: [{ path: "q3-sales-summary.md" }] },
      },
    ],
  })
  const download = await screen.findByRole("link", { name: "Download q3-sales-summary.md" })
  expect(classes(download)).toContain("[@media(hover:none)]:opacity-100")
  document.body.replaceChildren()

  mount(() => <Welcome agent="Loft" commands={[]} draft={emptyDraft} onDraft={noop} onSend={noop} />)
  expect(classes(screen.getByRole("button", { name: "Show other ideas" }))).toContain("[@media(hover:none)]:opacity-100")
  expect(classes(screen.getByRole("button", { name: "Summarize what's in my files" }).closest("li"))).toContain("ui-enter")
})

test("skill chips pair the soft accent fill with the accent ink", () => {
  const skillText = "/weekly-update draft the update"
  const message = mount(() => <UserMessage item={{ kind: "user", key: "user-1", at: 0, text: skillText, attachments: [] }} />)
  const messageChip = screen.getByText("Weekly update")
  expect(classes(messageChip)).toContain("bg-accent-soft")
  expect(classes(messageChip)).toContain("text-accent-ink")
  expect(classes(messageChip)).not.toContain("text-accent")
  message.unmount()

  mount(() => (
    <Composer
      agent="Loft"
      running={false}
      config={[]}
      usage={null}
      draft={{ text: skillText, attachments: [], quotes: [] }}
      onDraft={noop}
      onSend={noop}
      onCancel={noop}
      onConfigure={noop}
      commands={[{ name: "weekly-update", description: "Draft the weekly update" }]}
    />
  ))
  const composerChip = screen.getByRole("button", { name: "Don't use Weekly update" }).parentElement
  expect(classes(composerChip)).toContain("bg-accent-soft")
  expect(classes(composerChip)).toContain("text-accent-ink")
  expect(classes(composerChip)).not.toContain("text-accent")
})

test("copying pops the check icon in without losing the name that announces it", async () => {
  const clipboard = createFakeClipboard()
  const reply = render(() => (
    <ClipboardContext value={clipboard}>
      <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
        <Conversation
          view={{
            ...emptyView(),
            items: [
              { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
              { kind: "agent", key: "agent-1", at: 1, text: "Here is the report." },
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
    </ClipboardContext>
  ))
  const copy = screen.getByRole("button", { name: "Copy reply" })
  expect(classes(copy)).not.toContain("ui-icon-pop")
  fireEvent.click(copy)
  const popped = await screen.findByRole("button", { name: "Copied" })
  expect(classes(popped)).toContain("ui-icon-pop")
  reply.unmount()

  render(() => (
    <ClipboardContext value={createFakeClipboard()}>
      <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
        <FilePreview path="q3-sales-summary.md" onShowInFiles={noop} />
      </LoftdContext>
    </ClipboardContext>
  ))
  await screen.findByRole("heading", { name: "Q3 sales summary" })
  fireEvent.click(await screen.findByRole("button", { name: "Copy" }))
  const fileCopied = await screen.findByRole("button", { name: "Copied" })
  expect(classes(fileCopied)).toContain("ui-icon-pop")
})

test("completed work opens through the measured collapsible surface", async () => {
  mount(() => <WorkBlock items={[toolItem("Reading notes", "read", "completed")]} live={false} agent="Loft" startedAt={0} />)
  const trigger = screen.getByRole("button", { name: /Read|Worked/ })
  fireEvent.click(trigger)
  await waitFor(() => expect(classes(collapsiblePanel(trigger))).toContain("ui-collapsible-panel"))
})
