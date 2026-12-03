import type { PermissionOption, SessionConfigOption, ToolCall, ToolKind } from "@agentclientprotocol/sdk"
import type { Loftd } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { classList } from "./tokens.ts"
import { emptyView, type Prompt, type SessionView, type TimelineItem } from "../src/state/workspace.ts"
import { LIVE_PREVIEW, WorkBlock, type WorkItem } from "../src/views/activity.tsx"
import { blockedBy, QuestionCard, questionOf, ScopePopover, type QuestionCardData } from "../src/views/cards.tsx"
import {
  Composer,
  Conversation,
  type Draft,
  emptyDraft,
  encodePromptWithQuotes,
  PermissionCard,
  UserMessage,
} from "../src/views/conversation.tsx"

function toolItem(title: string, kind: ToolKind, status: ToolCall["status"]): WorkItem {
  const settled = status === "completed" || status === "failed"
  return {
    kind: "tool",
    key: `${title}-${kind}-${status ?? "pending"}`,
    at: 0,
    doneAt: settled ? 0 : null,
    call: { toolCallId: `${title}-${kind}`, title, kind, status },
  }
}

function startedAt(): number {
  return Date.now()
}

function noop(): void {
  return undefined
}

const singleQuestion: QuestionCardData = {
  id: "source",
  questions: [
    {
      id: "source",
      prompt: "Which sheet should I chart?",
      options: [{ label: "sales-q3.csv" }],
    },
  ],
}

const twoQuestions: QuestionCardData = {
  id: "chart",
  header: "Chart setup",
  questions: [
    {
      id: "source",
      prompt: "Which sheet should I chart?",
      options: [{ label: "sales-q3.csv" }, { label: "sales-q4.csv", recommended: true }],
    },
    {
      id: "kind",
      prompt: "Which chart works best?",
      options: [{ label: "Bar" }, { label: "Line" }],
      allowFreeText: true,
    },
  ],
}

test("a failed workspace step reads Failed and never Skipped", () => {
  const at = startedAt()
  render(() => <WorkBlock items={[toolItem("Reading notes", "read", "failed")]} live agent="Loft" startedAt={at} />)
  expect(screen.getByText("Failed")).toBeTruthy()
  expect(screen.queryByText("Skipped")).toBeNull()
})

test("a failed step stays visible when live work is trimmed to the latest preview", () => {
  const reads = Array.from({ length: 8 }, (_, index) => toolItem(`Reading file ${index + 1}`, "read", "completed"))
  const items = [toolItem("Saving the report", "edit", "failed"), ...reads]
  const at = startedAt()
  render(() => <WorkBlock items={items} live agent="Loft" startedAt={at} />)
  expect(items.length).toBeGreaterThan(LIVE_PREVIEW)
  expect(screen.getByText("Saving the report")).toBeTruthy()
  expect(screen.queryByText("Reading file 1")).toBeNull()
  expect(screen.getByText(`${items.length - LIVE_PREVIEW - 1} earlier steps`)).toBeTruthy()
})

test("a live step waiting on a decision says Waiting for you", () => {
  const at = startedAt()
  render(() => <WorkBlock items={[toolItem("Reading notes", "read", "in_progress")]} live waiting agent="Loft" startedAt={at} />)
  expect(screen.getByText(/Waiting for you…/)).toBeTruthy()
  expect(screen.queryByText(/Working…/)).toBeNull()
})

test("a running desktop step offers Watch", () => {
  const at = startedAt()
  render(() => <WorkBlock items={[toolItem("Opening the desktop", "other", "in_progress")]} live agent="Loft" startedAt={at} onWatch={noop} />)
  expect(screen.getByRole("button", { name: "Watch" })).toBeTruthy()
})

test("a finished desktop step offers no Watch", () => {
  const at = startedAt()
  render(() => <WorkBlock items={[toolItem("Opening the desktop", "other", "completed")]} live agent="Loft" startedAt={at} onWatch={noop} />)
  expect(screen.queryByRole("button", { name: "Watch" })).toBeNull()
})

test("a question card walks through each question and sends every answer", async () => {
  const answers: string[] = []
  render(() => <QuestionCard data={twoQuestions} agent="Loft" status="pending" onSubmit={(answer) => answers.push(answer)} />)
  expect(screen.getByText("1 / 2")).toBeTruthy()
  expect(screen.getByText("Suggested")).toBeTruthy()
  expect(screen.getByText("Type something else…")).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: /sales-q4\.csv/ }))
  await waitFor(() => expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(false))
  fireEvent.click(screen.getByRole("button", { name: "Next" }))
  expect(await screen.findByText("2 / 2")).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: /Line/ }))
  await waitFor(() => expect(screen.getByRole("button", { name: "Send answer" }).hasAttribute("disabled")).toBe(false))
  fireEvent.click(screen.getByRole("button", { name: "Send answer" }))
  await waitFor(() => expect(answers).toHaveLength(1))
  const [answer] = answers
  expect(answer).toContain("Which sheet should I chart?")
  expect(answer).toContain("sales-q4.csv")
  expect(answer).toContain("Line")
})

test("minimising a question keeps the typed draft", async () => {
  render(() => <QuestionCard data={twoQuestions} agent="Loft" status="pending" onSubmit={noop} />)
  fireEvent.click(screen.getByRole("radio", { name: /sales-q4\.csv/ }))
  await waitFor(() => expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(false))
  fireEvent.click(screen.getByRole("button", { name: "Next" }))
  fireEvent.click(await screen.findByRole("button", { name: /Type something else/ }))
  const input = (await screen.findByRole("textbox", { name: "Type something else" })) as HTMLTextAreaElement
  fireEvent.input(input, { target: { value: "A donut chart" } })
  await waitFor(() => expect(input.value).toBe("A donut chart"))
  fireEvent.click(screen.getByRole("button", { name: "Minimize question" }))
  expect(await screen.findByText("Question pending · 2 / 2")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Expand question" }))
  const restored = (await screen.findByRole("textbox", { name: "Type something else" })) as HTMLTextAreaElement
  await waitFor(() => expect(restored.value).toBe("A donut chart"))
})

test("skipping a question records that it was skipped", async () => {
  const answers: string[] = []
  render(() => <QuestionCard data={singleQuestion} agent="Loft" status="pending" onSubmit={(answer) => answers.push(answer)} />)
  fireEvent.click(screen.getByRole("button", { name: "Skip" }))
  await waitFor(() => expect(answers).toHaveLength(1))
  expect(answers[0]).toContain("Skipped this question.")
  expect(await screen.findByText("Skipped")).toBeTruthy()
})

test("an answered question settles into a question and answer recap", () => {
  render(() => <QuestionCard data={twoQuestions} agent="Loft" status="completed" onSubmit={noop} />)
  expect(screen.getAllByText("Q")).toHaveLength(2)
  expect(screen.getAllByText("✓")).toHaveLength(2)
  expect(screen.getByText("Which sheet should I chart?")).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Chart setup" })).toBeNull()
})

test("a question card is read from the tool call's card metadata", () => {
  const call: ToolCall = {
    toolCallId: "call-1",
    title: "Asking which sheet",
    _meta: { "loftbox/card": { kind: "question", data: singleQuestion } },
  }
  expect(questionOf(call)?.questions).toHaveLength(1)
  expect(questionOf({ toolCallId: "call-2", title: "Nothing" })).toBeNull()
})

test("the scope popover explains where work happens in plain words", async () => {
  render(() => <ScopePopover />)
  fireEvent.click(screen.getByRole("button", { name: "Your workspace only" }))
  expect(await screen.findByText(/Works only inside your workspace files/)).toBeTruthy()
  expect(screen.getByText(/Tasks in this workspace share your files/)).toBeTruthy()
  expect(screen.getByText(/Uses connected apps first, then the desktop’s browser, then the desktop itself/)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Your workspace only" }))
  await waitFor(() => expect(screen.queryByText(/Works only inside your workspace files/)).toBeNull())
})

test("a spending limit still points at the admin, and a provider limit no longer does", () => {
  const budget = blockedBy("loftbox_budget exceeded, rate limit resets at 14:00")
  expect(budget?.id).toBe("budget")
  expect(budget?.description).toBe("Work resumes 14:00. Your admin can raise the limit sooner.")
  expect(blockedBy("429 Too Many Requests")).toBeNull()
  expect(blockedBy("Stream error: rate limit reached")).toBeNull()
})

type UploadGate = { readonly promise: Promise<void>; readonly resolve: () => void; readonly fail: (reason: Error) => void }

function uploadGate(): UploadGate {
  const box: { resolve?: () => void; fail?: (reason: Error) => void } = {}
  const promise = new Promise<void>((resolve, reject) => {
    box.resolve = () => resolve()
    box.fail = (reason: Error) => reject(reason)
  })
  return { promise, resolve: () => box.resolve?.(), fail: (reason: Error) => box.fail?.(reason) }
}

function loftdWithPut(put: (path: string) => Promise<void>): Loftd {
  const base = createTestLoftd({ delayScale: 0 })
  return { ...base, files: { ...base.files, put: (path: string) => put(path) } }
}

function composerHarness(loftd: Loftd, initial: Draft, onSend: (prompt: Prompt) => void) {
  const [draft, setDraft] = createSignal<Draft>(initial)
  return () => (
    <LoftdContext value={loftd}>
      <Composer
        agent="Loft"
        running={false}
        config={[]}
        usage={null}
        draft={draft()}
        onDraft={setDraft}
        onSend={(prompt) => onSend(prompt)}
        onCancel={noop}
        onConfigure={noop}
        commands={[]}
      />
    </LoftdContext>
  )
}

function pickFile(name: string): void {
  const picker = document.querySelector('input[type="file"]') as HTMLInputElement | null
  expect(picker).not.toBeNull()
  if (picker) fireEvent.change(picker, { target: { files: [new File(["body"], name, { type: "text/plain" })] } })
}

test("sending waits for an in-flight upload instead of dropping the file", async () => {
  const gate = uploadGate()
  const sent: Prompt[] = []
  render(composerHarness(loftdWithPut(() => gate.promise), { text: "Send this", attachments: [], quotes: [] }, (prompt) => sent.push(prompt)))
  pickFile("meeting-notes.txt")
  expect(await screen.findByText("Uploading meeting-notes.txt")).toBeTruthy()
  expect(screen.getByText("Uploading files…")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  expect(sent).toHaveLength(0)
  gate.resolve()
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.attachments).toEqual(["meeting-notes.txt"])
  expect(sent[0]?.text).toBe("Send this")
})

test("a failed upload is reported and the file never joins the message", async () => {
  const gate = uploadGate()
  const sent: Prompt[] = []
  render(composerHarness(loftdWithPut(() => gate.promise), { text: "Send this", attachments: [], quotes: [] }, (prompt) => sent.push(prompt)))
  pickFile("meeting-notes.txt")
  await screen.findByText("Uploading meeting-notes.txt")
  gate.fail(new Error("no space left"))
  expect(await screen.findByText("Couldn't upload meeting-notes.txt")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.attachments).toEqual([])
})

test("encodePromptWithQuotes lays out each quote above the message", () => {
  expect(encodePromptWithQuotes("Check this", [{ text: "line one\nline two" }])).toBe("> line one\n> line two\n\nCheck this")
  expect(encodePromptWithQuotes("Only text")).toBe("Only text")
  expect(encodePromptWithQuotes("  ", [{ text: "Just a quote" }])).toBe("> Just a quote")
})

test("a quoted excerpt is shown above the composer and sent as a blockquote", async () => {
  const sent: Prompt[] = []
  render(
    composerHarness(
      createTestLoftd({ delayScale: 0 }),
      { text: "Check the numbers", attachments: [], quotes: [{ text: "Revenue grew 6.4%", source: "q3-sales-summary.md" }] },
      (prompt) => sent.push(prompt),
    ),
  )
  expect(screen.getByText("Revenue grew 6.4%")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Remove quote" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.text).toBe("> Revenue grew 6.4%\n> — source: q3-sales-summary.md\n\nCheck the numbers")
})

test("a quote chip can be removed before sending", async () => {
  render(
    composerHarness(
      createTestLoftd({ delayScale: 0 }),
      { text: "", attachments: [], quotes: [{ text: "Revenue grew 6.4%" }] },
      noop,
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Remove quote" }))
  await waitFor(() => expect(screen.queryByText("Revenue grew 6.4%")).toBeNull())
})

test("a quoted excerpt alone is enough to send", async () => {
  const sent: Prompt[] = []
  render(
    composerHarness(
      createTestLoftd({ delayScale: 0 }),
      { text: "", attachments: [], quotes: [{ text: "Only the quote" }] },
      (prompt) => sent.push(prompt),
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.text).toBe("> Only the quote")
})

function permissionItem(options: readonly PermissionOption[], path?: string): Extract<TimelineItem, { kind: "permission" }> {
  return {
    kind: "permission",
    key: "permission-1",
    at: 0,
    requestId: "request-1",
    toolCall: { toolCallId: "call-1", title: "Save report.md", locations: path === undefined ? undefined : [{ path }] },
    options,
    answer: null,
    closed: null,
  }
}

const threeOptions: readonly PermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always allow in this task", kind: "allow_always" },
  { optionId: "reject", name: "Don't allow", kind: "reject_once" },
]

test("an approval shows where it writes and folds away on Escape without answering", async () => {
  const answered: string[] = []
  render(() => <PermissionCard item={permissionItem(threeOptions, "reports/q3.md")} agent="Loft" onAnswer={(optionId) => answered.push(optionId)} />)
  expect(screen.getByText("Your files")).toBeTruthy()
  expect(screen.getByText("reports/q3.md")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Don't allow" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Always allow in this task" }).getAttribute("title")).toBe(
    "Allows this action for the rest of this task",
  )
  fireEvent.keyDown(screen.getByRole("button", { name: "Allow" }), { key: "Escape" })
  expect(await screen.findByRole("button", { name: "Show" })).toBeTruthy()
  expect(answered).toHaveLength(0)
  fireEvent.click(screen.getByRole("button", { name: "Show" }))
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }))
  await waitFor(() => expect(answered).toEqual(["allow"]))
})

test("more than three approval options fold the rest into a menu", async () => {
  const answered: string[] = []
  const options: readonly PermissionOption[] = [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "always", name: "Always allow in this task", kind: "allow_always" },
    { optionId: "workspace", name: "Always allow in this workspace", kind: "allow_always" },
    { optionId: "reject", name: "Don't allow", kind: "reject_once" },
  ]
  render(() => <PermissionCard item={permissionItem(options)} agent="Loft" onAnswer={(optionId) => answered.push(optionId)} />)
  expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Don't allow" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Always allow in this task" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "More approval options" }))
  fireEvent.click(await screen.findByText("Always allow in this task"))
  await waitFor(() => expect(answered).toEqual(["always"]))
})

test("a declined approval explains what happens next", () => {
  const item = { ...permissionItem(threeOptions), answer: "reject" }
  render(() => <PermissionCard item={item} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("You declined: Save report.md — Loft will try another way or ask you.")).toBeTruthy()
})

const shellOptions: readonly PermissionOption[] = [
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
  { optionId: "always-allow", name: "Always allow", kind: "allow_always" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
  { optionId: "always-deny", name: "Always deny", kind: "reject_always" },
]

function shellPermission(command: string, answer: string | null): Extract<TimelineItem, { kind: "permission" }> {
  return {
    kind: "permission",
    key: "permission-shell",
    at: 0,
    requestId: "request-shell",
    toolCall: { toolCallId: "call-shell", title: "shell", kind: "execute", rawInput: { command } },
    options: shellOptions,
    answer,
    closed: null,
  }
}

function commandItem(): Extract<TimelineItem, { kind: "permission" }> {
  return shellPermission("ls -la", null)
}

test("an approval for a shell command shows the command it will run", () => {
  render(() => <PermissionCard item={commandItem()} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("Loft would like to run a command")).toBeTruthy()
  expect(screen.getByText("ls -la")).toBeTruthy()
  expect(screen.queryByText(/would like to shell/)).toBeNull()
})

test("a settled approval still names the command it allowed", () => {
  const item = shellPermission("ls -la", "allow")
  render(() => <PermissionCard item={item} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("You allowed: run `ls -la`")).toBeTruthy()
})

test("a declined shell approval still names the command", () => {
  const item = shellPermission("ls -la", "deny")
  render(() => <PermissionCard item={item} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("You declined: run `ls -la` — Loft will try another way or ask you.")).toBeTruthy()
})

test("an approval without a command keeps the tool's own title", () => {
  render(() => <PermissionCard item={permissionItem(threeOptions)} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("Loft would like to save report.md")).toBeTruthy()
})

test("an expanded shell step shows the command it ran", async () => {
  const item: WorkItem = {
    kind: "tool",
    key: "tool-shell",
    at: 0,
    doneAt: null,
    call: { toolCallId: "call-shell", title: "shell", kind: "execute", status: "in_progress", rawInput: { command: "ls -la" } },
  }
  render(() => <WorkBlock items={[item]} live agent="Loft" startedAt={startedAt()} />)
  const trigger = document.querySelector("[aria-expanded]")
  if (trigger) fireEvent.click(trigger)
  expect(await screen.findByText("ls -la")).toBeTruthy()
})

test("a shell approval reads as running a command, and the extra options name the task scope", async () => {
  render(() => <PermissionCard item={shellPermission("printf hi", null)} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("Loft would like to run a command")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "More approval options" }))
  expect(await screen.findByText("Always allow in this task")).toBeTruthy()
  expect(screen.getByText("Always deny in this task")).toBeTruthy()
})

test("a settled shell approval names the action, not the tool", () => {
  render(() => <PermissionCard item={shellPermission("printf hi", "deny")} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("You declined: run `printf hi` — Loft will try another way or ask you.")).toBeTruthy()
})

test("a settled file step names the action instead of the raw tool", async () => {
  const item: WorkItem = {
    kind: "tool",
    key: "fs-write",
    at: 0,
    doneAt: 0,
    call: { toolCallId: "fs-write", title: "fs", status: "completed", rawInput: { action: "write", path: "notes.md" } },
  }
  render(() => <WorkBlock items={[item]} live={false} agent="Loft" startedAt={0} />)
  const trigger = document.querySelector("[aria-expanded]")
  expect(trigger).not.toBeNull()
  if (trigger) fireEvent.click(trigger)
  expect(await screen.findByText("Saved a file")).toBeTruthy()
})

test("the Skills menu says what it is when the agent offers none", async () => {
  render(composerHarness(createTestLoftd({ delayScale: 0 }), emptyDraft, noop))
  fireEvent.click(screen.getByRole("button", { name: "Skills and connectors" }))
  expect(await screen.findByText("No skills yet.")).toBeTruthy()
  expect(screen.getByText(/Skills come from your agent/)).toBeTruthy()
})

const toolbarConfig: readonly SessionConfigOption[] = [
  {
    id: "mode",
    name: "Approval",
    category: "mode",
    type: "select",
    currentValue: "ask",
    options: [
      { value: "ask", name: "Ask before actions" },
      { value: "auto", name: "Auto edit" },
    ],
  },
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "stub-openai-completions",
    options: [{ value: "stub-openai-completions", name: "stub-openai-completions" }],
  },
]

function toolbarHarness(running: boolean, draft: Draft) {
  return () => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Composer
        agent="Loft"
        running={running}
        config={toolbarConfig}
        usage={null}
        draft={draft}
        onDraft={noop}
        onSend={noop}
        onCancel={noop}
        onConfigure={noop}
        commands={[]}
      />
    </LoftdContext>
  )
}

test("the composer toolbar wraps before it shrinks controls or long select labels", () => {
  render(toolbarHarness(false, emptyDraft))
  const toolbar = document.querySelector('[data-composer="toolbar"]') as HTMLElement | null
  expect(toolbar).not.toBeNull()
  expect(toolbar?.className).toContain("flex-wrap")
  for (const name of ["mode", "model"]) {
    const control = toolbar?.querySelector(`[data-composer="${name}"]`) as HTMLElement | null
    expect(control).not.toBeNull()
    expect(control?.className).toContain("min-w-0")
    expect(control?.className).toContain("[&>button>span:first-child]:truncate")
  }
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy()
})

test("Stop stays on the toolbar while a turn runs, even with nothing typed", () => {
  render(toolbarHarness(true, emptyDraft))
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy()
})

function userItem(text: string): Extract<TimelineItem, { kind: "user" }> {
  return { kind: "user", key: "user-1", at: 0, text, attachments: [] }
}

test("a long message collapses and can be opened again", async () => {
  const long = Array.from({ length: 20 }, (_, index) => `Line ${index + 1} of a much longer note`).join("\n")
  render(() => <UserMessage item={userItem(long)} />)
  fireEvent.click(screen.getByRole("button", { name: "Show more" }))
  expect(await screen.findByRole("button", { name: "Show less" })).toBeTruthy()
})

test("a short message has no collapse control", () => {
  render(() => <UserMessage item={userItem("Quick question about the chart")} />)
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull()
})

test("quoted text in a sent message renders as an excerpt above the message", () => {
  render(() => <UserMessage item={userItem("> Revenue grew 6.4%\n> — source: q3-sales-summary.md\n\nSummarise this")} />)
  expect(screen.getByText("Revenue grew 6.4%")).toBeTruthy()
  expect(screen.getByText("— q3-sales-summary.md")).toBeTruthy()
  expect(screen.getByText("Summarise this")).toBeTruthy()
})

function earlyStopItems(): TimelineItem[] {
  return [
    { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
    { kind: "tool", key: "tool-1", at: 1, doneAt: 2, call: { toolCallId: "call-1", title: "Reading notes", kind: "read", status: "completed" } },
    { kind: "agent", key: "agent-1", at: 3, text: "Here is the start of the report" },
    { kind: "error", key: "error-1", at: 4, message: "The provider stopped responding." },
  ]
}

function conversationView(): SessionView {
  return { ...emptyView(), items: earlyStopItems() }
}

function ConversationHarness(props: { onContinue?: () => void }) {
  return (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={conversationView()}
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
        onContinue={props.onContinue}
      />
    </LoftdContext>
  )
}

test("a reply that stops early says so and offers to continue the task", async () => {
  let continued = 0
  render(() => (
    <ConversationHarness
      onContinue={() => {
        continued += 1
      }}
    />
  ))
  expect(await screen.findByText("This reply stopped early")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Continue task" }))
  expect(continued).toBe(1)
})

test("without a continue handler an early stop offers Send again", async () => {
  render(() => <ConversationHarness />)
  expect(await screen.findByRole("button", { name: "Send again" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Continue task" })).toBeNull()
})

test("a number picks that answer while the card has focus", async () => {
  render(() => <QuestionCard data={twoQuestions} agent="Loft" status="pending" onSubmit={noop} />)
  const first = screen.getByRole("radio", { name: /sales-q3\.csv/ })
  fireEvent.keyDown(first, { key: "2" })
  await waitFor(() => expect(screen.getByRole("radio", { name: /sales-q4\.csv/ }).getAttribute("aria-checked")).toBe("true"))
})

test("a reply starts at the column's edge, with no avatar gutter beside it", async () => {
  render(() => <ConversationHarness />)
  const prose = await screen.findByText("Here is the start of the report")
  const turn = prose.closest('[data-turn-prose="true"]')
  expect([...(turn?.children ?? [])].some((block) => block.contains(prose))).toBe(true)
  expect(classList(turn?.parentElement)).toContain("max-w-3xl")
  expect(screen.getByRole("textbox", { name: "Message Loft" })).toBeTruthy()
})

test("a connected action approval shows the actual tool and the arguments that will be sent", () => {
  const item = {
    ...permissionItem(threeOptions),
    toolCall: { toolCallId: "record", title: "records · Write", kind: "execute" as const, rawInput: { server: "records", tool: "write", arguments: { record: "42", value: "Approved" } } },
  }
  render(() => <PermissionCard item={item} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("Loft would like to use records · Write")).toBeTruthy()
  expect(screen.getByText("Action details")).toBeTruthy()
  expect(screen.getByText(/"record": "42"/)).toBeTruthy()
  expect(screen.getByText(/"value": "Approved"/)).toBeTruthy()
})

test("an Office approval distinguishes replacement from creating a new file", () => {
  const item = {
    ...permissionItem(threeOptions),
    toolCall: { toolCallId: "office", title: "Save Word document `brief.docx`", kind: "edit" as const, rawInput: { server: "loft-office", tool: "make_docx", arguments: { outPath: "brief.docx", markdown: "revised", overwrite: true } }, locations: [{ path: "brief.docx" }] },
  }
  render(() => <PermissionCard item={item} agent="Loft" onAnswer={noop} />)
  expect(screen.getByText("Loft would like to save Word document `brief.docx`")).toBeTruthy()
  expect(screen.getByText("Replace the existing file if it exists.")).toBeTruthy()
  expect(screen.queryByText("Action details")).toBeNull()
})
