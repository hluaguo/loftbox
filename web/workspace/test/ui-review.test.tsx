import type { Loftd, TerminalApi } from "@loftbox/shared/api"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button } from "@loftbox/shared/ui/button"
import { Segmented } from "@loftbox/shared/ui/segmented"
import { StubNotice } from "@loftbox/shared/ui/stub-notice"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { createSignal } from "solid-js"
import { expect, test } from "vitest"
import { LoftdContext } from "../src/loftd-context.ts"
import { Connectors } from "../src/views/connectors.tsx"
import { HandoffCard, ConnectCard } from "../src/views/cards.tsx"
import { FilePreview } from "../src/views/file-preview.tsx"
import { MainTabs, TASK_TAB } from "../src/views/main-tabs.tsx"
import { RichText } from "../src/views/rich-text.tsx"
import { Settings } from "../src/views/settings.tsx"
import { SidePane, type SideTab } from "../src/views/side-pane.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function classes(element: Element | null | undefined): readonly string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
}

function noop(): void {
  return undefined
}

function loftdWith(overrides: Partial<Loftd>): Loftd {
  return { ...createTestLoftd({ delayScale: 0 }), ...overrides }
}

function renderMainTabs(props: { files: readonly string[]; active: string }) {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={props.files}
        active={props.active}
        onActive={noop}
        onClose={noop}
        onShowInFiles={noop}
        actions={<span />}
        task={<p>Task conversation</p>}
      />
    </LoftdContext>
  ))
}

function renderSidePane(props: { tab: SideTab; loftd?: Loftd; control?: boolean }) {
  return render(() => (
    <LoftdContext value={props.loftd ?? createTestLoftd({ delayScale: 0 })}>
      <SidePane
        tab={props.tab}
        onTab={noop}
        onClose={noop}
        agent="Loft"
        agentBusy={false}
        highlightFile={null}
        onOpenFile={noop}
        control={props.control ?? false}
        onControl={noop}
      />
    </LoftdContext>
  ))
}

function renderPreview(path: string) {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <FilePreview path={path} onShowInFiles={noop} />
    </LoftdContext>
  ))
}

function offGrid(container: HTMLElement): readonly string[] {
  const found = new Set<string>()
  for (const element of container.querySelectorAll<HTMLElement>("[class]")) {
    for (const token of classes(element)) {
      if (/^(?:p[xytrbl]?|m[xytrbl]?|gap|space-[xy])-[123]\.5$/.test(token)) found.add(token)
    }
  }
  return [...found].toSorted()
}

test("every radius named by the review resolves to a governed tier", async () => {
  renderMainTabs({ files: ["q3-sales-summary.md"], active: TASK_TAB })
  expect(classes(screen.getByText("MD"))).toContain("rounded-lg")
  expect(classes(screen.getByRole("button", { name: "Close q3-sales-summary.md" }))).toContain("rounded-full")
  cleanup()

  renderSidePane({ tab: "files" })
  fireEvent.click(await screen.findByRole("button", { name: "Open notes" }))
  await screen.findByRole("button", { name: "Open notes/kickoff-2026-11-20.md" })
  expect(classes(screen.getByRole("button", { name: "Your files" }))).toContain("rounded-lg")
  expect(classes(screen.getByRole("button", { name: "notes" }))).toContain("rounded-lg")
  cleanup()

  render(() => <RichText source={"Run `pnpm test` before you commit."} />)
  expect(classes(screen.getByText("pnpm test"))).toContain("rounded-md")
  cleanup()

  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Connectors />
    </LoftdContext>
  ))
  await screen.findByRole("button", { name: "Connect HubSpot" })
  const tile = screen.getByText("Google Drive").closest("li")?.querySelector("span[aria-hidden='true']")
  expect(classes(tile)).toContain("rounded-lg")
})

type VariantCase = {
  readonly action: string
  readonly surface: string
  readonly variant: string
  readonly show: () => Promise<Element>
}

const variantCases: readonly VariantCase[] = [
  {
    action: "Take control",
    surface: "handoff card",
    variant: "ui-btn-secondary",
    show: async () => {
      render(() => <HandoffCard reason="The report needs a password." agent="Loft" status="pending" control={false} onTakeControl={noop} />)
      return screen.getByRole("button", { name: "Take control" })
    },
  },
  {
    action: "Take control",
    surface: "desktop pane",
    variant: "ui-btn-secondary",
    show: async () => {
      renderSidePane({ tab: "desktop", control: false })
      return screen.getByRole("button", { name: "Take control" })
    },
  },
  {
    action: "Hand back",
    surface: "desktop pane",
    variant: "ui-btn-primary",
    show: async () => {
      renderSidePane({ tab: "desktop", control: true })
      return screen.getByRole("button", { name: "Hand back to Loft" })
    },
  },
  {
    action: "Connect",
    surface: "connect card",
    variant: "ui-btn-primary",
    show: async () => {
      render(() => (
        <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
          <ConnectCard connector="hubspot" agent="Loft" status="pending" />
        </LoftdContext>
      ))
      return screen.findByRole("button", { name: "Connect" })
    },
  },
  {
    action: "Connect",
    surface: "connectors page",
    variant: "ui-btn-primary",
    show: async () => {
      render(() => (
        <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
          <Connectors />
        </LoftdContext>
      ))
      return screen.findByRole("button", { name: "Connect HubSpot" })
    },
  },
  {
    action: "Download",
    surface: "file toolbar",
    variant: "ui-btn-ghost",
    show: async () => {
      renderPreview("q3-sales-summary.md")
      return screen.findByRole("link", { name: "Download" })
    },
  },
  {
    action: "Download",
    surface: "file row",
    variant: "ui-btn-ghost",
    show: async () => {
      renderSidePane({ tab: "files" })
      return screen.findByRole("link", { name: "Download q3-sales-summary.md" })
    },
  },
]

test.each(variantCases)("$action uses one documented variant on the $surface", async ({ variant, show }) => {
  const control = await show()
  expect(classes(control)).toContain(variant)
})

test("an empty connector catalog uses the shared empty state", async () => {
  const base = createTestLoftd({ delayScale: 0 })
  const loftd = loftdWith({
    connectors: { ...base.connectors, list: async () => [], subscribe: () => () => undefined },
  })
  render(() => (
    <LoftdContext value={loftd}>
      <Connectors />
    </LoftdContext>
  ))
  expect(await screen.findByRole("heading", { level: 2, name: "No apps are turned on yet" })).toBeTruthy()
  expect(screen.getByText("When your admin turns one on, it appears here.")).toBeTruthy()
})

test("an empty files pane uses the same empty state", async () => {
  const base = createTestLoftd({ delayScale: 0 })
  const loftd = loftdWith({ files: { ...base.files, listDir: async () => [] } })
  renderSidePane({ tab: "files", loftd })
  expect(await screen.findByRole("heading", { level: 2, name: "No files yet" })).toBeTruthy()
  expect(screen.getByText("Files you upload or your agent creates show up here.")).toBeTruthy()
})

test("a file that will not open is an ErrorNotice, not an empty state", async () => {
  renderPreview("diagram.png")
  const image = await screen.findByRole("img", { name: "diagram.png" })
  fireEvent.error(image)
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("Couldn't open this file")
  expect(classes(alert)).toContain("rounded-xl")
  expect(classes(alert)).toContain("border-line")
  expect(screen.queryByRole("heading", { name: "Couldn't open this file" })).toBeNull()
})

test("a dropped terminal is an ErrorNotice", async () => {
  const closeable: TerminalApi = {
    open(_onData, onClose) {
      queueMicrotask(() => onClose?.())
      return {
        ready: Promise.resolve(),
        write: noop,
        resize: noop,
        close: noop,
      }
    },
  }
  renderSidePane({ tab: "terminal", loftd: loftdWith({ terminal: closeable }) })
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("Disconnected from the terminal.")
})

test("the focus target headings keep the shared focus ring", async () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Connectors />
    </LoftdContext>
  ))
  const connectors = await screen.findByRole("heading", { name: "Connectors" })
  connectors.focus()
  expect(document.activeElement).toBe(connectors)
  expect(classes(connectors)).not.toContain("outline-none")
  cleanup()

  render(() => (
    <Settings
      agents={[]}
      signIn={{}}
      vaults={{}}
      prompts={[]}
      agent={null}
      onSignInAgain={noop}
      onMethod={noop}
      onTerminal={noop}
      onAnswer={noop}
    />
  ))
  const settings = await screen.findByRole("heading", { name: "Settings" })
  settings.focus()
  expect(document.activeElement).toBe(settings)
  expect(classes(settings)).not.toContain("outline-none")
})

test("the touched surfaces keep their padding on the 4 px grid", async () => {
  const offenders = new Set<string>()
  const collect = () => {
    for (const token of offGrid(document.body)) offenders.add(token)
  }

  render(() => <Button>Send</Button>)
  collect()
  cleanup()

  render(() => <Badge size="xs">Suggested</Badge>)
  collect()
  cleanup()

  render(() => (
    <Segmented
      label="View"
      items={[
        { value: "list", label: "List" },
        { value: "grid", label: "Grid" },
      ]}
      value="list"
      onValueChange={noop}
    />
  ))
  collect()
  cleanup()

  render(() => <StubNotice stubs={[{ id: "loftd.files", label: "Workspace files", replaceWith: "a FilesApi" }]} />)
  collect()
  cleanup()

  render(() => <HandoffCard reason="The report needs a password." agent="Loft" status="pending" control={false} onTakeControl={noop} />)
  collect()
  cleanup()

  renderMainTabs({ files: ["q3-sales-summary.md"], active: TASK_TAB })
  collect()
  cleanup()

  renderSidePane({ tab: "files" })
  await screen.findByRole("button", { name: "Open q3-sales-summary.md" })
  collect()
  cleanup()

  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Connectors />
    </LoftdContext>
  ))
  await screen.findByRole("button", { name: "Connect HubSpot" })
  collect()
  cleanup()

  renderPreview("q3-sales-summary.md")
  await screen.findByRole("heading", { name: "Q3 sales summary" })
  collect()
  cleanup()

  expect([...offenders].toSorted()).toEqual([])
})

function underlines(element: Element): readonly string[] {
  return classes(element)
    .filter((token) => token.startsWith("after:") || token.startsWith("data-selected:after:"))
    .toSorted()
}

test("the strip scrolls the selected tab into view, caps tab width and keeps its own scrollbar", async () => {
  const scrolled: Element[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function scrollIntoView(...args: Parameters<Element["scrollIntoView"]>) {
    scrolled.push(this)
    return Reflect.apply(original, this, args)
  }
  try {
    const firstSeven = ["notes.md", "table.csv", "chart.svg", "report.html", "data.bin", "doc.pdf", "letter.txt"]
    const [files, setFiles] = createSignal(firstSeven)
    const [active, setActive] = createSignal("letter.txt")
    render(() => (
      <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
        <MainTabs
          title="Q3 sales summary"
          files={files()}
          active={active()}
          onActive={setActive}
          onClose={noop}
          onShowInFiles={noop}
          actions={<span />}
          task={<p>Task conversation</p>}
        />
      </LoftdContext>
    ))
    const strip = screen.getByRole("tablist", { name: "Open in this task" })
    await waitFor(() => expect(scrolled).toContain(within(strip).getByRole("tab", { name: /letter\.txt/ })))
    expect(classes(strip)).toContain("overflow-x-auto")
    expect(classes(strip).some((token) => token.includes("scrollbar-width:none"))).toBe(true)
    for (const tab of within(strip).getAllByRole("tab")) expect(classes(tab)).toContain("max-w-40")

    scrolled.length = 0
    setFiles([...firstSeven, "sample.png"])
    setActive("sample.png")
    const eighth = await within(strip).findByRole("tab", { name: /sample\.png/ })
    await waitFor(() => expect(scrolled).toContain(eighth))

    const third = within(strip).getByRole("tab", { name: /chart\.svg/ })
    fireEvent.click(third)
    await waitFor(() => expect(scrolled).toContain(third))
  } finally {
    Element.prototype.scrollIntoView = original
  }
})

test("the task and pane tabs share one underline implementation", async () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <MainTabs
        title="Q3 sales summary"
        files={[]}
        active={TASK_TAB}
        onActive={noop}
        onClose={noop}
        onShowInFiles={noop}
        actions={<span />}
        task={<p>Task conversation</p>}
      />
    </LoftdContext>
  ))
  const taskTab = screen.getByRole("tab", { name: /Q3 sales summary/ })
  const taskUnderline = underlines(taskTab)
  cleanup()

  const { PaneTabs } = await import("@loftbox/shared/ui/tabs")
  render(() => (
    <PaneTabs
      label="Workspace"
      value="desktop"
      onValueChange={noop}
      items={[{ value: "desktop", label: "Desktop", panel: () => <p>Desktop panel</p> }]}
    />
  ))
  const paneTab = screen.getByRole("tab", { name: "Desktop" })
  expect(taskUnderline).toEqual(underlines(paneTab))
})
