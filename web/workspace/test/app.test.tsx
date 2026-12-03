import type { Loftd } from "@loftbox/shared/api"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { workspaceStorageKey } from "../src/state/storage.ts"
import { reportDesktopControl } from "./fixtures/desktop-viewer.ts"
import { TEST_TENANT } from "./fixtures/fake-status.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

function renderApp(loftd: Loftd = createTestLoftd({ delayScale: 0 })) {
  return render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
}

function rows(pattern: RegExp): HTMLElement[] {
  return screen
    .queryAllByRole("button", { name: pattern })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
}

function task(pattern: RegExp): HTMLElement {
  const [first] = rows(pattern)
  if (!first) throw new Error(`No task row matched ${String(pattern)}`)
  return first
}

function taskIn(scope: HTMLElement, pattern: RegExp): HTMLElement {
  const [first] = within(scope)
    .queryAllByRole("button", { name: pattern })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
  if (!first) throw new Error(`No task row matched ${String(pattern)}`)
  return first
}

async function openableTask(pattern: RegExp): Promise<HTMLElement> {
  return waitFor(() => task(pattern))
}

function composer(agent = "Loft") {
  return screen.getByRole("textbox", { name: `Message ${agent}` }) as HTMLTextAreaElement
}

async function type(text: string) {
  const box = composer()
  fireEvent.input(box, { target: { value: text } })
  await waitFor(() => expect(box.value).toBe(text))
}

async function startFromSuggestion(label: string) {
  screen.getByRole("button", { name: label }).click()
  await waitFor(() => expect(composer().value.length).toBeGreaterThan(0))
  screen.getByRole("button", { name: "Send" }).click()
}

test("starts on a new task with the side panel closed and past tasks under Recent", async () => {
  renderApp()
  const recent = await screen.findByRole("region", { name: "Recent" })
  expect(taskIn(recent, /Q3 sales summary/)).toBeTruthy()
  expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeTruthy()
  expect(composer()).toBeTruthy()
  expect(screen.getByRole("tablist", { name: "Workspace" }).closest("[inert]")).toBeTruthy()
})

test("a suggestion fills the composer instead of sending", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  screen.getByRole("button", { name: "Summarize what's in my files" }).click()
  await waitFor(() => expect(composer().value).toMatch(/Look through my workspace files/))
  expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Show other ideas" })).toBeNull()
  fireEvent.input(composer(), { target: { value: "" } })
  ;(await screen.findByRole("button", { name: "Show other ideas" })).click()
  expect(await screen.findByRole("button", { name: "Draft a follow-up email from my notes" })).toBeTruthy()
})

test("opening a past task replays its work summary and the file it made", async () => {
  renderApp()
  ;(await openableTask(/Q3 sales summary/)).click()
  expect(await screen.findByText(/Here's the Q3 picture/)).toBeTruthy()
  const work = screen.getByRole("button", { name: "Read 1 file, ran 1 step, updated 1 file" })
  expect(screen.queryByRole("list", { name: "What Loft did" })).toBeNull()
  work.click()
  expect(await screen.findByRole("list", { name: "What Loft did" })).toBeTruthy()
  const files = screen.getByRole("region", { name: "File from this reply" })
  expect(within(files).getByRole("button", { name: "Open q3-sales-summary.md" })).toBeTruthy()
  expect(within(files).getByRole("link", { name: "Download q3-sales-summary.md" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Copy reply" })).toBeTruthy()
})

test("opening a file from a reply opens it as a tab beside the task, and Show in files lists it where it can be deleted", async () => {
  renderApp()
  ;(await openableTask(/Q3 sales summary/)).click()
  ;(await screen.findByRole("button", { name: "Open q3-sales-summary.md" })).click()
  const tabs = screen.getByRole("tablist", { name: "Open in this task" })
  const fileTab = await within(tabs).findByRole("tab", { name: "q3-sales-summary.md" })
  await waitFor(() => expect(fileTab.getAttribute("aria-selected")).toBe("true"))
  expect(await screen.findByText(/Revenue grew 6\.4% quarter over quarter/)).toBeTruthy()
  screen.getByRole("button", { name: "Close q3-sales-summary.md" }).click()
  await waitFor(() => expect(within(tabs).getByRole("tab", { name: /Q3 sales summary/ }).getAttribute("aria-selected")).toBe("true"))
  ;(await screen.findByRole("button", { name: "Open q3-sales-summary.md" })).click()
  ;(await screen.findByRole("button", { name: "Show in files" })).click()
  const filesTab = await screen.findByRole("tab", { name: "Files" })
  await waitFor(() => expect(filesTab.getAttribute("aria-selected")).toBe("true"))
  const filesList = await screen.findByRole("list", { name: "This task's outputs" })
  expect(within(filesList).getByText("q3-sales-summary.md")).toBeTruthy()
  screen.getByRole("button", { name: "Delete q3-sales-summary.md" }).click()
  ;(await screen.findByRole("button", { name: "Confirm delete q3-sales-summary.md" })).click()
  await waitFor(() => expect(screen.queryByRole("button", { name: "Delete q3-sales-summary.md" })).toBeNull())
})

test("terminal keeps output across tab switches and desktop toggles control", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  const frame = (await screen.findByTitle("Workspace desktop")) as HTMLIFrameElement
  expect(frame.getAttribute("src")).not.toContain("control=1")
  screen.getByRole("button", { name: "Take control" }).click()
  await waitFor(() => expect(frame.getAttribute("src")).toContain("control=1"))
  reportDesktopControl("held", frame)
  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
  expect(frame.getAttribute("src")).toContain("control=1")
  expect(screen.getAllByTitle("Workspace desktop").length).toBe(1)

  screen.getByRole("tab", { name: "Terminal" }).click()
  const terminalPanel = await screen.findByRole("tabpanel", { name: "Terminal" })
  const input = within(terminalPanel).getByRole("textbox", { name: "Terminal input" }) as HTMLInputElement
  fireEvent.input(input, { target: { value: "echo terminal-kept" } })
  await waitFor(() => expect(input.hasAttribute("data-filled")).toBe(true))
  const form = input.closest("form")
  expect(form).not.toBeNull()
  if (form) fireEvent.submit(form)
  expect(await within(terminalPanel).findByText(/terminal-kept/)).toBeTruthy()

  screen.getByRole("tab", { name: "Files" }).click()
  const filesPanel = await screen.findByRole("tabpanel", { name: "Files" })
  expect(await within(filesPanel).findByRole("list", { name: "Workspace files" })).toBeTruthy()
  const fileInput = filesPanel.querySelector('input[type="file"]') as HTMLInputElement | null
  expect(fileInput).not.toBeNull()
  if (fileInput) {
    const upload = new File(["uploaded body"], "uploaded-note.txt", { type: "text/plain" })
    fireEvent.change(fileInput, { target: { files: [upload] } })
  }
  expect(await within(filesPanel).findByText("uploaded-note.txt")).toBeTruthy()

  screen.getByRole("tab", { name: "Terminal" }).click()
  const reopenedTerminal = await screen.findByRole("tabpanel", { name: "Terminal" })
  expect(within(reopenedTerminal).getByText(/terminal-kept/)).toBeTruthy()

  screen.getByRole("button", { name: "Close panel" }).click()
  const reopen = await screen.findByRole("button", { name: "Show desktop and files" })
  reopen.click()
  expect(await screen.findByRole("tablist", { name: "Workspace" })).toBeTruthy()
})

test("a task waiting for approval moves to Needs you, and allowing it saves the file", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Turn a spreadsheet into a chart and summary")
  const approval = await screen.findByRole("region", { name: "Approval needed" })
  const needsYou = await screen.findByRole("region", { name: "Needs you" })
  expect(taskIn(needsYou, /Turn sales-q3\.csv/)).toBeTruthy()
  within(approval).getByRole("button", { name: "Allow" }).click()
  expect(await screen.findByText(/Done\. Here's the short version/)).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull())
  ;(await screen.findByRole("button", { name: "Open turn-sales-q3-csv-into-a-chart-a.html" })).click()
  const page = (await screen.findByTitle("Preview of turn-sales-q3-csv-into-a-chart-a.html")) as HTMLIFrameElement
  expect(page.getAttribute("sandbox")).toBe("allow-scripts")
  expect(page.getAttribute("src")).toBeTruthy()
})

test("declining permission skips saving the file", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Summarize what's in my files")
  const approval = await screen.findByRole("region", { name: "Approval needed" })
  within(approval).getByRole("button", { name: "Don't allow" }).click()
  expect(await screen.findByText(/No problem, I didn't save anything/)).toBeTruthy()
  expect(screen.getByText(/You declined/)).toBeTruthy()
  expect(screen.queryByRole("region", { name: /from this reply/ })).toBeNull()
})

test("typing while an approval is pending declines it and sends the message next", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Summarize what's in my files")
  await screen.findByRole("region", { name: "Approval needed" })
  await waitFor(() => expect(composer().placeholder).toBe("Or tell Loft what to do instead…"))
  await type("Show me first, don't save")
  screen.getByRole("button", { name: "Queue message" }).click()
  expect(await screen.findByText(/You declined/)).toBeTruthy()
  expect(await screen.findByText("Show me first, don't save")).toBeTruthy()
})

test("messages sent while the agent works are queued and sent when it finishes", async () => {
  renderApp(createTestLoftd({ delayScale: 0.05 }))
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Summarize what's in my files")
  await screen.findByRole("button", { name: "Stop" })
  await type("Keep it under one page")
  screen.getByRole("button", { name: "Queue message" }).click()
  const queue = await screen.findByRole("region", { name: "Queued messages" })
  expect(within(queue).getByText("Keep it under one page")).toBeTruthy()
  expect(within(queue).getByText("Sends when Loft finishes")).toBeTruthy()
  const approval = await screen.findByRole("region", { name: "Approval needed" }, { timeout: 3000 })
  within(approval).getByRole("button", { name: "Allow" }).click()
  await waitFor(() => expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull(), { timeout: 3000 })
  expect(screen.getByText("Keep it under one page")).toBeTruthy()
})

test("removing a queued message keeps it from sending", async () => {
  renderApp(createTestLoftd({ delayScale: 0.05 }))
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Summarize what's in my files")
  await screen.findByRole("button", { name: "Stop" })
  await type("Never mind this")
  screen.getByRole("button", { name: "Queue message" }).click()
  ;(await screen.findByRole("button", { name: "Remove queued message 1" })).click()
  await waitFor(() => expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull())
  const approval = await screen.findByRole("region", { name: "Approval needed" }, { timeout: 3000 })
  within(approval).getByRole("button", { name: "Allow" }).click()
  expect(await screen.findByText(/Done\. Here's the short version/, {}, { timeout: 3000 })).toBeTruthy()
  expect(screen.queryByText("Never mind this")).toBeNull()
})

test("files attached in the composer upload to the workspace and travel with the message", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  const picker = document.querySelector('input[type="file"]') as HTMLInputElement | null
  expect(picker).not.toBeNull()
  if (picker) fireEvent.change(picker, { target: { files: [new File(["notes"], "meeting-notes.txt", { type: "text/plain" })] } })
  const toSend = await screen.findByRole("list", { name: "Files to send" })
  expect(within(toSend).getByText("meeting-notes.txt")).toBeTruthy()
  await type("Pull the action items out of this")
  screen.getByRole("button", { name: "Send" }).click()
  const sent = await screen.findByRole("list", { name: "Attached files" })
  expect(within(sent).getByText("meeting-notes.txt")).toBeTruthy()
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  ;(await screen.findByRole("tab", { name: "Files" })).click()
  const filesList = await screen.findByRole("list", { name: "Workspace files" })
  expect(within(filesList).getByText("meeting-notes.txt")).toBeTruthy()
})

test("reloading closes an approval that was already answered", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  renderApp(loftd)
  await openableTask(/Q3 sales summary/)
  await startFromSuggestion("Turn a spreadsheet into a chart and summary")
  within(await screen.findByRole("region", { name: "Approval needed" })).getByRole("button", { name: "Allow" }).click()
  await waitFor(() => expect(screen.getByRole("button", { name: "Copy reply" })).toBeTruthy())
  cleanup()

  renderApp(loftd)
  ;(await openableTask(/Turn sales-q3\.csv/)).click()
  expect(await screen.findByText(/Allowed: Save turn-sales-q3-csv-into-a-chart-a\.html/)).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Approval needed" })).toBeNull()
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull()
})

test("search filters the task list", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  const search = screen.getByRole("textbox", { name: "Search tasks" })
  fireEvent.input(search, { target: { value: "pricing" } })
  await waitFor(() => expect(rows(/Q3 sales summary/)).toHaveLength(0))
  expect(task(/Competitor pricing/)).toBeTruthy()
  fireEvent.input(search, { target: { value: "zebra" } })
  expect(await screen.findByText(/No tasks match/)).toBeTruthy()
})

test("chooses the draft agent in the composer and remembers an explicit default", async () => {
  renderApp()
  ;(await screen.findByRole("combobox", { name: "Model or agent" })).click()
  ;(await screen.findByRole("option", { name: "Claude Code" })).click()
  expect(await screen.findByRole("textbox", { name: "Message Claude Code" })).toBeTruthy()
  screen.getByRole("button", { name: "New task" }).click()
  expect(await screen.findByRole("textbox", { name: "Message Loft" })).toBeTruthy()
  screen.getByRole("button", { name: "Settings" }).click()
  ;(await screen.findByRole("combobox", { name: "Default agent" })).click()
  ;(await screen.findByRole("option", { name: "Claude Code" })).click()
  screen.getByRole("button", { name: "New task" }).click()
  expect(await screen.findByRole("textbox", { name: "Message Claude Code" })).toBeTruthy()
  cleanup()
  renderApp()
  expect(await screen.findByRole("textbox", { name: "Message Claude Code" })).toBeTruthy()
})

test("a skill from the composer menu shows as a chip and sends as its command", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  screen.getByRole("button", { name: "Skills and connectors" }).click()
  const skills = await screen.findByRole("region", { name: "Skills" })
  expect(within(skills).getByText(/From your admin/)).toBeTruthy()
  within(skills).getByRole("button", { name: /Meeting notes/ }).click()
  await waitFor(() => expect(composer().value).toBe("/meeting-notes "))
  expect(screen.getByRole("button", { name: "Don't use Meeting notes" })).toBeTruthy()
  await type("/meeting-notes from Tuesday's call")
  screen.getByRole("button", { name: "Send" }).click()
  const sent = await screen.findByText("from Tuesday's call")
  expect(sent.textContent).toContain("Meeting notes")
})

test("taking control of the desktop shows a hand-back bar above the composer", async () => {
  renderApp()
  ;(await openableTask(/Q3 sales summary/)).click()
  await screen.findByRole("button", { name: "Open q3-sales-summary.md" })
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  ;(await screen.findByRole("button", { name: "Take control" })).click()
  const frame = (await screen.findByTitle("Workspace desktop")) as HTMLIFrameElement
  await waitFor(() => expect(frame.getAttribute("src")).toContain("control=1"))
  reportDesktopControl("held", frame)
  const bar = await screen.findByRole("region", { name: "Desktop control" })
  within(bar).getByRole("button", { name: "Hand back" }).click()
  await waitFor(() => expect(screen.queryByRole("region", { name: "Desktop control" })).toBeNull())
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()
})

test("a tool the admin blocked explains who decides instead of showing the raw error", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  await type("Search the web for Contoso's latest news")
  screen.getByRole("button", { name: "Send" }).click()
  const notice = await screen.findByText("Web search isn't turned on for your workspace")
  expect(notice).toBeTruthy()
  expect(screen.getByText(/Your admin decides which tools your workspace can use/)).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Ask admin" })).toBeNull()
})

test("an agent can hand the desktop to the user to sign in, and continues after hand back", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  await type("Sign in to the supplier portal and get the invoice")
  screen.getByRole("button", { name: "Send" }).click()
  const card = await screen.findByRole("region", { name: "Your turn on the desktop" })
  within(card).getByRole("button", { name: "Take control" }).click()
  const frame = (await screen.findByTitle("Workspace desktop")) as HTMLIFrameElement
  await waitFor(() => expect(frame.getAttribute("src")).toContain("control=1"))
  reportDesktopControl("held", frame)
  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
  expect(within(card).getByText("You're using the desktop")).toBeTruthy()
  within(await screen.findByRole("region", { name: "Desktop control" })).getByRole("button", { name: "Hand back" }).click()
  expect(await screen.findByText(/you're signed in/)).toBeTruthy()
  expect(screen.getByText("You handed the desktop back")).toBeTruthy()
})

test("Ask to revise brings the file into the composer and returns to the task", async () => {
  renderApp()
  ;(await openableTask(/Q3 sales summary/)).click()
  ;(await screen.findByRole("button", { name: "Open q3-sales-summary.md" })).click()
  const tabs = screen.getByRole("tablist", { name: "Open in this task" })
  await within(tabs).findByRole("tab", { name: "q3-sales-summary.md" })
  screen.getByRole("button", { name: "Ask to revise" }).click()
  await waitFor(() => expect(within(tabs).getByRole("tab", { name: "Q3 sales summary" }).getAttribute("aria-selected")).toBe("true"))
  const toSend = await screen.findByRole("list", { name: "Files to send" })
  expect(within(toSend).getByText("q3-sales-summary.md")).toBeTruthy()
  expect(document.activeElement).toBe(composer())
  screen.getByRole("button", { name: "Remove q3-sales-summary.md" }).click()
  await waitFor(() => expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull())
})

test("settling a task offers an Undo in the row, and filed work comes back with new activity", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull()
  screen.getByRole("button", { name: "Task actions for Competitor pricing" }).click()
  ;(await screen.findByRole("menuitem", { name: "Settle task" })).click()
  expect(await screen.findByText(/Moved to Settled/)).toBeTruthy()
  expect(rows(/Competitor pricing/)).toHaveLength(1)
  expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull()
  screen.getByRole("button", { name: "Undo" }).click()
  await waitFor(() => expect(screen.queryByText(/Moved to Settled/)).toBeNull())
  expect(rows(/Competitor pricing/)).toHaveLength(1)
  expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull()
  cleanup()
  localStorage.setItem(workspaceStorageKey("loftbox:settled:v1", TEST_TENANT), JSON.stringify({ "s-pricing": true }))
  renderApp()
  ;(await screen.findByRole("button", { name: "Settled (1)" })).click()
  ;(await waitFor(() => task(/Competitor pricing/))).click()
  expect(await screen.findByRole("textbox", { name: "Message Loft" })).toBeTruthy()
  await type("Refresh the pricing comparison")
  screen.getByRole("button", { name: "Send" }).click()
  await waitFor(() => expect(screen.queryByRole("button", { name: "Settled (1)" })).toBeNull())
  const working = await screen.findByRole("region", { name: "Working" })
  expect(taskIn(working, /Competitor pricing/)).toBeTruthy()
})

test("a composed draft survives a remount", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  renderApp(loftd)
  await screen.findByRole("heading", { name: "What should we work on?" })
  await type("Compare the two pricing pages before Friday")
  await waitFor(() => expect(localStorage.getItem(workspaceStorageKey("loftbox:drafts:v1", TEST_TENANT))).toContain("Compare the two pricing pages before Friday"))
  cleanup()
  renderApp(loftd)
  await waitFor(() => expect(composer().value).toBe("Compare the two pricing pages before Friday"))
})

test("structured questions run end to end and keep a recap of the answer", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  fireEvent.click(screen.getByRole("button", { name: "Show other ideas" }))
  await screen.findByRole("button", { name: "Draft a follow-up email from my notes" })
  fireEvent.click(screen.getByRole("button", { name: "Show other ideas" }))
  await waitFor(() => expect(screen.queryByRole("button", { name: "Check a website's pricing for me" })).toBeTruthy())
  await startFromSuggestion("Check a website's pricing for me")
  const card = await screen.findByRole("region", { name: "Company" })
  expect(within(card).getByText("Which company's pricing should I check?")).toBeTruthy()
  expect(within(card).getByText("Suggested")).toBeTruthy()
  const option = within(card).getByRole("radio", { name: /Contoso/ })
  fireEvent.click(option)
  await waitFor(() => expect(option.getAttribute("aria-checked")).toBe("true"))
  await waitFor(() => expect((within(card).getByRole("button", { name: "Send answer" }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(within(card).getByRole("button", { name: "Send answer" }))
  const recap = await screen.findByRole("region", { name: "Answered question from Loft" })
  expect(within(recap).getByText("Contoso")).toBeTruthy()
  expect(await screen.findByText(/Here's how Contoso prices their plans/)).toBeTruthy()
  expect(await screen.findByText(/\$32 per seat \/ month/)).toBeTruthy()
})

test("a narrow viewport opens tasks in a drawer and keeps the side pane mounted as a sheet", async () => {
  setViewportWidth(500)
  renderApp()
  window.dispatchEvent(new Event("resize"))
  await screen.findByRole("heading", { name: "What should we work on?" })
  expect(screen.queryByRole("navigation", { name: "Tasks" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Show desktop and files" })).toBeTruthy()
  const showTasks = await screen.findByRole("button", { name: "Show tasks" })
  showTasks.click()
  expect(await screen.findByRole("navigation", { name: "Tasks" })).toBeTruthy()
  await waitFor(() => expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy())
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("navigation", { name: "Tasks" })).toBeNull())

  screen.getByRole("button", { name: "Show desktop and files" }).click()
  const desktop = (await screen.findByTitle("Workspace desktop")) as HTMLIFrameElement
  expect(desktop.closest("[hidden]")).toBeNull()
  screen.getByRole("button", { name: "Hide desktop and files" }).click()
  await waitFor(() => expect(desktop.closest("[hidden]")).toBeTruthy())
  expect(screen.getByTitle("Workspace desktop")).toBe(desktop)
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  await waitFor(() => expect(desktop.closest("[hidden]")).toBeNull())
})

test("closing the inline right pane leaves no box behind once its motion settles", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  const panel = await waitFor(() => {
    const found = document.querySelector('[data-panel="side"]')
    if (!found) throw new Error("No inline side panel")
    return found as HTMLElement
  })
  expect(panel.hasAttribute("data-closed")).toBe(false)
  expect(panel.className).toContain("overflow-clip")

  screen.getByRole("button", { name: "Hide desktop and files" }).click()
  expect(panel.hasAttribute("data-closed")).toBe(false)
  await waitFor(() => expect(panel.hasAttribute("data-closed")).toBe(true))
  expect(panel.className).toContain("max-w-0")
  expect(panel.className).toContain("overflow-clip")
  expect(panel.hasAttribute("inert")).toBe(true)
  expect(screen.getByRole("tablist", { name: "Workspace" })).toBeTruthy()
})

test("sending a first prompt retains typing focus when the new composer mounts", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  const draft = composer()
  draft.focus()
  await type("Keep working")
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await screen.findByRole("button", { name: "Stop" })
  await waitFor(() => expect(document.activeElement).toBe(composer()))
})

test("closing the inline pane returns focus to its visible toggle", async () => {
  renderApp()
  await openableTask(/Q3 sales summary/)
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  const close = await screen.findByRole("button", { name: "Close panel" })
  close.focus()
  close.click()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show desktop and files" })))
})
