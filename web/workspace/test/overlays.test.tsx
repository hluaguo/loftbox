import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

async function narrowWorkspace() {
  setViewportWidth(500)
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <App />
    </LoftdContext>
  ))
  window.dispatchEvent(new Event("resize"))
  await screen.findByRole("heading", { name: "What should we work on?" })
}

function panelOf(element: Element | null): HTMLElement {
  const panel = element?.closest(".fixed")
  if (!(panel instanceof HTMLElement)) throw new Error("no panel around the element")
  return panel
}

async function openSheet() {
  const trigger = await screen.findByRole("button", { name: "Show desktop and files" })
  trigger.focus()
  fireEvent.click(trigger)
  const panel = await screen.findByRole("button", { name: "Close panel" })
  return { trigger, panel, sheet: panelOf(panel) }
}

async function openSettings() {
  fireEvent.click(await screen.findByRole("button", { name: "Show tasks" }))
  const drawer = await screen.findByRole("navigation", { name: "Tasks" })
  fireEvent.click(within(drawer).getByRole("button", { name: "Settings" }))
  return screen.findByRole("heading", { name: "Settings" })
}

test("the side sheet takes focus when it opens", async () => {
  await narrowWorkspace()
  const { sheet } = await openSheet()
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
})

test("Escape from inside the side sheet returns focus to the button that opened it", async () => {
  await narrowWorkspace()
  const { trigger, panel } = await openSheet()
  panel.focus()
  fireEvent.keyDown(panel, { key: "Escape" })
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(document.querySelector(".bg-scrim:not([hidden])")).toBeNull()
})

test("the side sheet backdrop is a presentation layer, not a tab stop", async () => {
  await narrowWorkspace()
  await openSheet()
  const backdrop = document.querySelector(".bg-scrim") as HTMLElement | null
  expect(backdrop).toBeTruthy()
  expect(backdrop?.getAttribute("role")).toBe("presentation")
  expect(backdrop?.tabIndex).toBe(-1)
})

test("Escape closes the side sheet and leaves the view behind it open", async () => {
  await narrowWorkspace()
  await openSettings()
  const { sheet } = await openSheet()
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(document.querySelector(".bg-scrim:not([hidden])")).toBeNull())
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy()
})

test("the tasks drawer takes focus when it opens", async () => {
  await narrowWorkspace()
  const trigger = await screen.findByRole("button", { name: "Show tasks" })
  trigger.focus()
  fireEvent.click(trigger)
  const drawer = await screen.findByRole("navigation", { name: "Tasks" })
  const sheet = panelOf(drawer)
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
})

test("Escape from inside the tasks drawer returns focus to the show-tasks button", async () => {
  await narrowWorkspace()
  const trigger = await screen.findByRole("button", { name: "Show tasks" })
  trigger.focus()
  fireEvent.click(trigger)
  const search = await screen.findByRole("textbox", { name: "Search tasks" })
  search.focus()
  fireEvent.keyDown(search, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("navigation", { name: "Tasks" })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

test("the tasks drawer backdrop is a presentation layer, not a tab stop", async () => {
  await narrowWorkspace()
  fireEvent.click(await screen.findByRole("button", { name: "Show tasks" }))
  await screen.findByRole("navigation", { name: "Tasks" })
  const backdrop = document.querySelector(".bg-scrim") as HTMLElement | null
  expect(backdrop).toBeTruthy()
  expect(backdrop?.getAttribute("role")).toBe("presentation")
  expect(backdrop?.tabIndex).toBe(-1)
})
