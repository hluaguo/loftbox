import { createAgent } from "@ui-sdk/solid/agent"
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { APP_MARKS } from "../src/state/app-marks.ts"
import { APPS } from "../src/state/apps.ts"
import { workspaceStorageKey } from "../src/state/storage.ts"
import { TEST_TENANT } from "./fixtures/fake-status.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

async function openMarketplace(loftd = createTestLoftd({ delayScale: 0 })) {
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  await screen.findAllByRole("button", { name: /Q3 sales summary/ })
  const entry = screen.getByRole("button", { name: "Marketplace" })
  fireEvent.click(entry)
  const heading = await screen.findByRole("heading", { level: 1, name: "Marketplace" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  return entry
}

function composer() {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Loft" })
}

test("the sidebar entry sits after Search tasks and opens a closable tab", async () => {
  const entry = await openMarketplace()
  const search = screen.getByRole("textbox", { name: "Search tasks" })
  expect(search.parentElement?.nextElementSibling).toBe(entry)
  expect(entry.getAttribute("aria-current")).toBe("page")
  expect(screen.getByRole("tab", { name: "Marketplace" }).getAttribute("aria-selected")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: "Close Marketplace" }))
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Marketplace" })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(entry))
  expect(entry.getAttribute("aria-current")).toBeNull()
})

test("the tab stays open with its search while a task is in front", async () => {
  const entry = await openMarketplace()
  const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Search the marketplace" })
  fireEvent.input(search, { target: { value: "notion" } })
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Gmail/ })).toBeNull())
  fireEvent.click(screen.getByRole("tab", { name: "New task" }))
  await waitFor(() => expect(entry.getAttribute("aria-current")).toBeNull())
  fireEvent.click(screen.getByRole("tab", { name: "Marketplace" }))
  await waitFor(() => expect(entry.getAttribute("aria-current")).toBe("page"))
  expect(search.isConnected).toBe(true)
  expect(search.value).toBe("notion")
})

test("search says when nothing matches and Escape clears it before closing", async () => {
  await openMarketplace()
  const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Search the marketplace" })
  search.focus()
  fireEvent.input(search, { target: { value: "zzzz" } })
  expect(await screen.findByRole("heading", { name: "No matches" })).toBeTruthy()
  fireEvent.keyDown(search, { key: "Escape" })
  await waitFor(() => expect(search.value).toBe(""))
  expect(screen.getByRole("tab", { name: "Marketplace" })).toBeTruthy()
  fireEvent.keyDown(search, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Marketplace" })).toBeNull())
})

test("an app's page says how sign-in works, claims no connection, and fills the composer", async () => {
  await openMarketplace()
  fireEvent.click(screen.getByRole("button", { name: /^Notion/ }))
  const heading = await screen.findByRole("heading", { level: 1, name: "Notion" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  expect(screen.getByText(/sign in with your own account/)).toBeTruthy()
  expect(screen.queryByText(/connected/i)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Use in a task" }))
  await waitFor(() => expect(composer().value).toBe("Use Notion in the desktop browser to "))
  await waitFor(() => expect(document.activeElement).toBe(composer()))
})

test("Escape on an app's page returns to its row", async () => {
  await openMarketplace()
  fireEvent.click(screen.getByRole("button", { name: /^Notion/ }))
  const heading = await screen.findByRole("heading", { level: 1, name: "Notion" })
  fireEvent.keyDown(heading, { key: "Escape" })
  await screen.findByRole("heading", { level: 1, name: "Marketplace" })
  await waitFor(() => expect(document.activeElement?.textContent).toContain("Notion"))
})

test("an added app is kept, listed under Added and offered in the composer menu", async () => {
  await openMarketplace()
  fireEvent.click(screen.getByRole("button", { name: "Add Trello" }))
  expect(await screen.findByRole("button", { name: "Remove Trello" })).toBeTruthy()
  expect(localStorage.getItem(workspaceStorageKey("loftbox:apps:v1", TEST_TENANT))).toBe('["trello"]')
  fireEvent.click(screen.getByRole("radio", { name: "Added" }))
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Gmail/ })).toBeNull())
  expect(screen.getByRole("button", { name: /^Trello/ })).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: "New task" }))
  fireEvent.click(await screen.findByRole("button", { name: "Skills and apps" }))
  fireEvent.click(within(await screen.findByRole("region", { name: "Apps" })).getByRole("button", { name: "Trello" }))
  await waitFor(() => expect(composer().value).toBe("Use Trello in the desktop browser to "))
})

test("a skill from the marketplace fills the composer", async () => {
  await openMarketplace()
  fireEvent.click(await screen.findByRole("button", { name: /^Meeting notes/ }))
  await waitFor(() => expect(composer().value).toBe("/meeting-notes "))
})

test("every control in the marketplace has its own name", async () => {
  await openMarketplace()
  const labels = createAgent()
    .snapshot()
    .filter((entry) => !entry.offPage && entry.component !== "more" && entry.component !== "resizable")
    .map((entry) => entry.label)
  expect(labels).toContain("Add Notion")
  expect(labels.filter((label, index) => !label || labels.indexOf(label) !== index)).toEqual([])
})

test("the catalog has unique ids and every mark belongs to an app", () => {
  const ids = APPS.map((app) => app.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(Object.keys(APP_MARKS).filter((id) => !ids.includes(id))).toEqual([])
})

test("configured connectors use the same marketplace and composer as website apps", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  const status = await loftd.status.get()
  await openMarketplace({ ...loftd, status: { get: async () => ({
    ...status,
    connectors: [{ name: "notion", loginUrl: "https://example.org/login" }, { name: "Warehouse" }],
  }) } })
  fireEvent.click(await screen.findByRole("button", { name: "Add Warehouse" }))
  expect(await screen.findByRole("button", { name: "Remove Warehouse" })).toBeTruthy()
  fireEvent.click(await screen.findByRole("button", { name: /^Notion/ }))
  expect((await screen.findByRole("link", { name: "Sign in to Notion" })).getAttribute("href")).toBe("https://example.org/login")
  expect(screen.queryByRole("button", { name: "Open desktop" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Use in a task" }))
  await waitFor(() => expect(composer().value).toBe("Use the notion connector to "))
})
