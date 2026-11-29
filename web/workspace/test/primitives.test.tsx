import { ActionMenu } from "@loftbox/shared/ui/menu"
import { IconButton } from "@loftbox/shared/ui/button"
import { Disclosure } from "@loftbox/shared/ui/disclosure"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { ChoiceSelect } from "@loftbox/shared/ui/select"
import { Segmented } from "@loftbox/shared/ui/segmented"
import { PaneTabs } from "@loftbox/shared/ui/tabs"
import css from "@loftbox/shared/theme.css?raw"
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"

const menuItems = [
  { value: "settle", label: "Settle task", description: "Files it under Settled and keeps it searchable" },
  { value: "move", label: "Move back to Recent" },
]

const choices = [
  { value: "loft-4", label: "Loft 4", description: "Balanced for everyday work" },
  { value: "loft-4-fast", label: "Loft 4 Fast" },
]

const description = "Balanced for everyday work"
const menuDescription = "Files it under Settled and keeps it searchable"

function classes(element: Element | null | undefined): readonly string[] {
  return (element?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
}

function openSelect(): void {
  fireEvent.click(screen.getByRole("combobox", { name: "Model" }))
}

function openMenu(): void {
  fireEvent.click(screen.getByRole("button", { name: "Task actions for Q3 sales summary" }))
}

const motionClasses = [
  "ui-popover-motion",
  "ui-tooltip-motion",
  "ui-collapsible-panel",
  "ui-dialog-backdrop",
  "ui-drawer-start",
  "ui-sheet-end",
  "ui-shimmer-text",
  "ui-hairline-beam",
  "ui-icon-pop",
  "ui-enter",
] as const

const reducedMotionMarker = "@media (prefers-reduced-motion: reduce)"

function reducedMotionBlocks(source: string): string {
  const blocks: string[] = []
  let start = source.indexOf(reducedMotionMarker)
  while (start !== -1) {
    let depth = 0
    let end = source.length - 1
    for (let cursor = source.indexOf("{", start) + 1; cursor < source.length; cursor++) {
      if (source[cursor] === "{") depth += 1
      if (source[cursor] !== "}") continue
      if (depth === 0) {
        end = cursor
        break
      }
      depth -= 1
    }
    blocks.push(source.slice(start, end + 1))
    start = source.indexOf(reducedMotionMarker, end + 1)
  }
  return blocks.join("\n")
}

const offGridToken = /^(?:p[xytrbl]?|m[xytrbl]?|gap|space-[xy])-[123]\.5$/

function offGrid(rows: readonly Element[]): readonly string[] {
  return rows.flatMap((row) => classes(row).filter((token) => offGridToken.test(token)))
}

test("a select trigger is named by the label it points at", () => {
  const { container } = render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  const trigger = container.querySelector<HTMLElement>('[data-slot="select-trigger"]')
  const labelId = trigger?.getAttribute("aria-labelledby") ?? ""
  expect(labelId).not.toBe("")
  expect(document.getElementById(labelId)?.textContent).toBe("Model")
  expect(screen.getByRole("combobox", { name: "Model" })).toBe(trigger)
})

test("a select description reads on the highlighted fill", async () => {
  render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  openSelect()
  await screen.findAllByRole("option")
  expect(classes(screen.getByText(description))).toContain("text-ink-muted")
})

test("a select row keeps the shared focus ring", async () => {
  render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  openSelect()
  for (const option of await screen.findAllByRole("option")) expect(classes(option)).not.toContain("outline-none")
})

test("an action menu description reads on the highlighted fill", async () => {
  render(() => (
    <ActionMenu label="Task actions for Q3 sales summary" trigger={<span aria-hidden="true">more</span>} items={menuItems} onAction={() => undefined} />
  ))
  openMenu()
  await screen.findAllByRole("menuitem")
  expect(classes(screen.getByText(menuDescription))).toContain("text-ink-muted")
})

test("an action menu row keeps the shared focus ring", async () => {
  render(() => (
    <ActionMenu label="Task actions for Q3 sales summary" trigger={<span aria-hidden="true">more</span>} items={menuItems} onAction={() => undefined} />
  ))
  openMenu()
  for (const item of await screen.findAllByRole("menuitem")) {
    expect(classes(item)).not.toContain("outline-none")
    expect(classes(item)).toContain("data-highlighted:bg-hover")
  }
})

test("the segmented indicator animates only its position and size", () => {
  const { container } = render(() => (
    <Segmented
      label="View"
      items={[
        { value: "list", label: "List" },
        { value: "grid", label: "Grid" },
      ]}
      value="list"
      onValueChange={() => undefined}
    />
  ))
  const indicator = container.querySelector('[data-slot="segmented-control-indicator"]')
  expect(classes(indicator)).not.toContain("transition-all")
  expect(classes(indicator)).toContain("transition-[left,top,width,height]")
  expect(classes(indicator)).toContain("motion-reduce:transition-none")
})

test("the theme carries the governed motion vocabulary without raw colours", () => {
  expect(css).toContain("--motion-slow: 240ms;")
  expect(css).toContain("--motion-ease-spring: cubic-bezier(0.22, 1, 0.36, 1);")
  for (const name of motionClasses) expect(css, `.${name} is missing`).toContain(`.${name}`)
  expect(css).toContain(".ui-tab-indicator")
  const governed = css.slice(css.indexOf(".ui-popover-motion"))
  expect(governed).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i)
  expect(governed).toContain("var(--motion-ease-spring)")
  expect(governed).toContain("var(--collapsible-panel-height)")
  expect(governed).toContain("var(--active-tab-left, 0px)")
  expect(governed).toContain("var(--active-tab-width, 0px)")
})

test("every governed motion class stops under reduced motion", () => {
  const reduced = reducedMotionBlocks(css)
  expect(reduced).not.toBe("")
  for (const name of [...motionClasses, "ui-tab-indicator"]) expect(reduced, `.${name} keeps moving`).toContain(`.${name}`)
  expect(reduced).toContain("animation: none;")
  expect(reduced).toContain("transition: none;")
  expect(reduced).toContain("color: var(--color-ink);")
  expect(reduced).toContain("-webkit-background-clip: border-box;")
  expect(reduced).toContain("background-color: var(--color-accent);")
})

test("a select panel uses the governed popover motion", async () => {
  render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  openSelect()
  await screen.findAllByRole("option")
  expect(classes(document.querySelector('[data-slot="select-content"]'))).toContain("ui-popover-motion")
})

test("a select chevron turns with the open state", () => {
  render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  const trigger = screen.getByRole("combobox", { name: "Model" })
  expect(classes(trigger)).toContain("group/select")
  const chevron = trigger.querySelector("svg")
  const tokens = classes(chevron)
  expect(tokens).toContain("transition-transform")
  expect(tokens).toContain("group-data-open/select:rotate-180")
  expect(tokens).toContain("motion-reduce:transition-none")
})

test("a menu panel uses the governed popover motion", async () => {
  render(() => (
    <ActionMenu label="Task actions for Q3 sales summary" trigger={<span aria-hidden="true">more</span>} items={menuItems} onAction={() => undefined} />
  ))
  openMenu()
  await screen.findAllByRole("menuitem")
  expect(classes(document.querySelector('[data-slot="menu-content"]'))).toContain("ui-popover-motion")
})

test("an icon button tooltip uses the governed tooltip motion", () => {
  render(() => <IconButton icon="close" label="Close panel" onClick={() => undefined} />)
  fireEvent.focus(screen.getByRole("button", { name: "Close panel" }))
  const tooltip = document.querySelector('[data-slot="tooltip-content"]')
  expect(classes(tooltip)).toContain("ui-tooltip-motion")
})

test("a disclosure panel uses the governed collapsible motion", () => {
  render(() => (
    <Disclosure summary="Steps" defaultOpen>
      <p>Step one</p>
    </Disclosure>
  ))
  expect(classes(document.querySelector('[data-slot="collapsible-panel"]'))).toContain("ui-collapsible-panel")
})

test("an error notice details panel uses the governed collapsible motion", async () => {
  render(() => <ErrorNotice message="Couldn't reach your workspace right now." details="ECONNREFUSED 127.0.0.1:8080" />)
  expect(classes(screen.getByRole("alert"))).toContain("ui-enter")
  fireEvent.click(screen.getByRole("button", { name: "Details" }))
  const pre = await screen.findByText("ECONNREFUSED 127.0.0.1:8080")
  expect(classes(pre.closest('[data-slot="collapsible-panel"]'))).toContain("ui-collapsible-panel")
})

test("pane tabs draw one shared sliding indicator under the selected tab", () => {
  render(() => (
    <PaneTabs
      label="Workspace"
      value="desktop"
      onValueChange={() => undefined}
      items={[
        { value: "desktop", label: "Desktop", panel: () => <p>Desktop panel</p> },
        { value: "files", label: "Files", panel: () => <p>Files panel</p> },
      ]}
    />
  ))
  const list = screen.getByRole("tablist", { name: "Workspace" })
  expect(classes(list)).toContain("relative")
  const indicators = list.querySelectorAll('[data-slot="tabs-indicator"]')
  expect(indicators.length).toBe(1)
  const tokens = classes(indicators[0])
  expect(tokens).toContain("ui-tab-indicator")
  expect(tokens).toContain("h-0.5")
  expect(tokens).toContain("rounded-full")
  expect(tokens).toContain("bg-ink")
  expect(tokens).toContain("motion-reduce:transition-none")
  for (const tab of screen.getAllByRole("tab")) expect(classes(tab).some((token) => token.startsWith("after:"))).toBe(false)
})

test("menu and select rows keep their padding on the 4 px grid", async () => {
  render(() => (
    <ActionMenu label="Task actions for Q3 sales summary" trigger={<span aria-hidden="true">more</span>} items={menuItems} onAction={() => undefined} />
  ))
  openMenu()
  expect(offGrid(await screen.findAllByRole("menuitem"))).toEqual([])
  cleanup()

  render(() => <ChoiceSelect label="Model" items={choices} value="loft-4" onValueChange={() => undefined} />)
  openSelect()
  expect(offGrid(await screen.findAllByRole("option"))).toEqual([])
})
