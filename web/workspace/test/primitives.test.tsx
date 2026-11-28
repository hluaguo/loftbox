import { ActionMenu } from "@loftbox/shared/ui/menu"
import { ChoiceSelect } from "@loftbox/shared/ui/select"
import { Segmented } from "@loftbox/shared/ui/segmented"
import { StubNotice } from "@loftbox/shared/ui/stub-notice"
import { fireEvent, render, screen } from "@solidjs/testing-library"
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

test("the stub notice border uses the governed warning token", () => {
  render(() => <StubNotice stubs={[{ id: "loftd.files", label: "Workspace files", replaceWith: "a FilesApi" }]} />)
  const trigger = screen.getByRole("button", { name: /Prototype/ })
  expect(classes(trigger)).toContain("border-warning")
  expect(classes(trigger)).not.toContain("border-warning/35")
})
