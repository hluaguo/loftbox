import type { Loftd } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { createAgent } from "@ui-sdk/solid/agent"
import type { JSX } from "@solidjs/web"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { type CiteSelection, FilePreview } from "../src/views/file-preview.tsx"
import { MainTabs, TASK_TAB } from "../src/views/main-tabs.tsx"
import { type SideTab, SidePane } from "../src/views/side-pane.tsx"

const agent = createAgent()

function preview(
  props: {
    path: string
    onAskToRevise?: (path: string) => void
    onCite?: (cite: CiteSelection) => void
  },
  loftd: Loftd = createTestLoftd({ delayScale: 0 }),
) {
  return render(() => (
    <LoftdContext value={loftd}>
      <FilePreview path={props.path} onShowInFiles={() => undefined} onAskToRevise={props.onAskToRevise} onCite={props.onCite} />
    </LoftdContext>
  ))
}

function renderTabs(props: {
  files?: readonly string[]
  active?: string
  leading?: JSX.Element
  onAskToRevise?: (path: string) => void
}) {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={props.files ?? []}
        active={props.active ?? TASK_TAB}
        onActive={() => undefined}
        onClose={() => undefined}
        onShowInFiles={() => undefined}
        actions={<span />}
        task={<p>Task conversation</p>}
        leading={props.leading}
        onAskToRevise={props.onAskToRevise}
      />
    </LoftdContext>
  ))
}

function renderSide(props: { tab: SideTab; taskFiles?: readonly string[]; loftd?: Loftd }) {
  return render(() => (
    <LoftdContext value={props.loftd ?? createTestLoftd({ delayScale: 0 })}>
      <SidePane
        tab={props.tab}
        onTab={() => undefined}
        onClose={() => undefined}
        agent="Loft"
        agentBusy={false}
        highlightFile={null}
        onOpenFile={() => undefined}
        desktopWanted={false}
        desktopAttempt={0}
        desktopControl="watching"
        onTakeDesktop={() => undefined}
        onHandBackDesktop={() => undefined}
        onViewerControl={() => undefined}
        taskFiles={props.taskFiles}
      />
    </LoftdContext>
  ))
}

function denyRemoval(loftd: Loftd, path: string): Loftd {
  return {
    ...loftd,
    files: {
      ...loftd.files,
      remove: async (target) => {
        if (target === path) throw new Error("Permission denied")
        await loftd.files.remove(target)
      },
    },
  }
}

function selectContents(element: Element) {
  const selection = window.getSelection()
  if (!selection) throw new Error("The test document has no selection")
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

test("markdown opens rendered and can switch to its source and back", async () => {
  preview({ path: "q3-sales-summary.md" })
  expect(await screen.findByRole("heading", { name: "Q3 sales summary" })).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: "Source" }))
  expect(await screen.findByText(/^# Q3 sales summary/)).toBeTruthy()
  expect(screen.queryByRole("heading", { name: "Q3 sales summary" })).toBeNull()
  fireEvent.click(screen.getByRole("radio", { name: "Rendered" }))
  expect(await screen.findByRole("heading", { name: "Q3 sales summary" })).toBeTruthy()
})

test("copy puts the file text on the clipboard and says Copied", async () => {
  preview({ path: "q3-sales-summary.md" })
  await screen.findByRole("heading", { name: "Q3 sales summary" })
  fireEvent.click(await screen.findByRole("button", { name: "Copy" }))
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy()
  expect(await navigator.clipboard.readText()).toContain("Revenue grew 6.4% quarter over quarter")
})

test("ask to revise reports the open file path", async () => {
  const revised: string[] = []
  preview({ path: "q3-sales-summary.md", onAskToRevise: (path) => revised.push(path) })
  fireEvent.click(await screen.findByRole("button", { name: "Ask to revise" }))
  expect(revised).toEqual(["q3-sales-summary.md"])
})

test("full screen expands the preview and Escape brings it back", async () => {
  preview({ path: "q3-sales-summary.md" })
  fireEvent.click(await screen.findByRole("button", { name: "Full screen" }))
  const exit = await screen.findByRole("button", { name: "Exit full screen" })
  fireEvent.keyDown(exit, { key: "Escape" })
  expect(await screen.findByRole("button", { name: "Full screen" })).toBeTruthy()
})

test("selecting preview text offers a cite pill that hands the excerpt to the composer", async () => {
  const cites: CiteSelection[] = []
  preview({ path: "q3-sales-summary.md", onCite: (cite) => cites.push(cite) })
  const paragraph = await screen.findByText(/Revenue grew 6\.4% quarter over quarter/)
  const selection = selectContents(paragraph)
  fireEvent.mouseUp(paragraph)
  fireEvent.click(await screen.findByRole("button", { name: "Cite in composer" }))
  expect(cites).toEqual([
    { path: "q3-sales-summary.md", excerpt: "Revenue grew 6.4% quarter over quarter, led by the South region." },
  ])
  expect(selection.isCollapsed).toBe(true)
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cite in composer" })).toBeNull())
})

test("an image that fails to load shows an honest unavailable state", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  await loftd.files.put("diagram.png", "diagram")
  preview({ path: "diagram.png" }, loftd)
  const image = await screen.findByRole("img", { name: "diagram.png" })
  fireEvent.error(image)
  expect(await screen.findByText("Couldn't open this file")).toBeTruthy()
  expect(screen.queryByRole("img", { name: "diagram.png" })).toBeNull()
})

test("a web page preview loads in a sandbox and says so", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  await loftd.files.put("report.html", "<h1>Report</h1>")
  preview({ path: "report.html" }, loftd)
  const frame = (await screen.findByTitle("Preview of report.html")) as HTMLIFrameElement
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  fireEvent.load(frame)
  expect(await screen.findByText(/Shown in a sandbox/)).toBeTruthy()
})

test("main tabs renders its leading slot inside the tab header", async () => {
  renderTabs({ leading: <button aria-label="Show sidebar">Menu</button> })
  const leading = await screen.findByRole("button", { name: "Show sidebar" })
  expect(leading.closest("header")).toBeTruthy()
  expect(screen.getByRole("tablist", { name: "Open in this task" })).toBeTruthy()
})

test("main tabs forwards ask to revise from the open file", async () => {
  const revised: string[] = []
  renderTabs({ files: ["q3-sales-summary.md"], active: "q3-sales-summary.md", onAskToRevise: (path) => revised.push(path) })
  fireEvent.click(await screen.findByRole("button", { name: "Ask to revise" }))
  expect(revised).toEqual(["q3-sales-summary.md"])
})

test("files groups this task's outputs apart from the rest", async () => {
  renderSide({ tab: "files", taskFiles: ["q3-sales-summary.md"] })
  expect(await screen.findByRole("heading", { name: "This task's outputs" })).toBeTruthy()
  const outputs = await screen.findByRole("list", { name: "This task's outputs" })
  expect(within(outputs).getByRole("button", { name: "Open q3-sales-summary.md" })).toBeTruthy()
  const others = await screen.findByRole("list", { name: "Other workspace files" })
  expect(within(others).getByRole("button", { name: "Open sales-q3.csv" })).toBeTruthy()
  expect(within(others).queryByRole("button", { name: "Open q3-sales-summary.md" })).toBeNull()
  expect(screen.queryByRole("list", { name: "Workspace files" })).toBeNull()
})

test("files keeps one list when none of them are this task's outputs", async () => {
  renderSide({ tab: "files", taskFiles: ["missing.md"] })
  expect(await screen.findByRole("list", { name: "Workspace files" })).toBeTruthy()
  expect(screen.queryByRole("list", { name: "This task's outputs" })).toBeNull()
})

test("canceling a delete keeps the file", async () => {
  renderSide({ tab: "files" })
  fireEvent.click(await screen.findByRole("button", { name: "Delete q3-sales-summary.md" }))
  fireEvent.click(await screen.findByRole("button", { name: "Keep q3-sales-summary.md" }))
  const list = screen.getByRole("list", { name: "Workspace files" })
  expect(within(list).getByRole("button", { name: "Open q3-sales-summary.md" })).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm delete q3-sales-summary.md" })).toBeNull())
})

test("confirming a delete removes the file from the list", async () => {
  renderSide({ tab: "files" })
  fireEvent.click(await screen.findByRole("button", { name: "Delete q3-sales-summary.md" }))
  fireEvent.click(await screen.findByRole("button", { name: "Confirm delete q3-sales-summary.md" }))
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open q3-sales-summary.md" })).toBeNull())
  expect(screen.getByRole("button", { name: "Open sales-q3.csv" })).toBeTruthy()
})

test("a delete that fails explains itself and keeps the file", async () => {
  renderSide({ tab: "files", loftd: denyRemoval(createTestLoftd({ delayScale: 0 }), "q3-sales-summary.md") })
  fireEvent.click(await screen.findByRole("button", { name: "Delete q3-sales-summary.md" }))
  fireEvent.click(await screen.findByRole("button", { name: "Confirm delete q3-sales-summary.md" }))
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("Couldn't delete q3-sales-summary.md")
  expect(screen.getByRole("button", { name: "Open q3-sales-summary.md" })).toBeTruthy()
  fireEvent.click(within(alert).getByRole("button", { name: "Details" }))
  expect(await screen.findByText("Permission denied")).toBeTruthy()
})

test("the desktop says its browser is separate from the one you use", async () => {
  renderSide({ tab: "desktop" })
  expect(await screen.findByText(/The desktop's browser is separate from your own/)).toBeTruthy()
})


test("Office content has a script-free preview, original download and accessible revision action", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  const revised: string[] = []
  await loftd.files.put("brief.docx", "Office contents")
  preview({ path: "brief.docx", onAskToRevise: (path) => revised.push(path) }, loftd)
  const frame = await screen.findByTitle("Preview of brief.docx")
  expect(frame.getAttribute("sandbox")).toBe("")
  expect(screen.getByText("Content preview. Download the original for full formatting and editing.")).toBeTruthy()
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("download")).toBe("brief.docx")
  fireEvent.load(frame)
  const controls = agent.snapshot().filter((entry) => !entry.offPage && entry.component !== "more")
  for (const entry of controls) expect(entry.label).toBeTruthy()
  expect(controls.map((entry) => entry.label)).toContain("Ask to revise")
  expect(controls.map((entry) => entry.label)).toContain("Full screen")
  const result = await agent.act({ steps: [{ ref: "Ask to revise", action: "press" }] })
  expect(result.ok, result.error?.message).toBe(true)
  expect(revised).toEqual(["brief.docx"])
})
