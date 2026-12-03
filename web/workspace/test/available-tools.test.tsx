import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { AvailableTools } from "../src/views/available-tools.tsx"
import { workspaceStorageKey } from "../src/state/storage.ts"
import { TEST_TENANT } from "./fixtures/fake-status.ts"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

async function openAvailableTools(loftd = createTestLoftd({ delayScale: 0 })) {
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  await screen.findAllByRole("button", { name: /Q3 sales summary/ })
  const entry = screen.getByRole("button", { name: "Available tools" })
  fireEvent.click(entry)
  const heading = await screen.findByRole("heading", { level: 1, name: "Available tools" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  return entry
}

function composer() {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Loft" })
}

test("the sidebar entry sits after Search tasks and opens a closable tab", async () => {
  const entry = await openAvailableTools()
  const search = screen.getByRole("textbox", { name: "Search tasks" })
  expect(search.parentElement?.nextElementSibling).toBe(entry)
  expect(entry.getAttribute("aria-current")).toBe("page")
  expect(screen.getByRole("tab", { name: "Available tools" }).getAttribute("aria-selected")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: "Close Available tools" }))
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Available tools" })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(entry))
  expect(entry.getAttribute("aria-current")).toBeNull()
})

test("the tab stays open with its search while a task is in front", async () => {
  const entry = await openAvailableTools()
  const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Search available tools" })
  fireEvent.input(search, { target: { value: "meeting" } })
  await waitFor(() => expect(screen.queryByRole("button", { name: "Use Weekly update" })).toBeNull())
  fireEvent.click(screen.getByRole("tab", { name: "New task" }))
  await waitFor(() => expect(entry.getAttribute("aria-current")).toBeNull())
  fireEvent.click(screen.getByRole("tab", { name: "Available tools" }))
  await waitFor(() => expect(entry.getAttribute("aria-current")).toBe("page"))
  expect(search.isConnected).toBe(true)
  expect(search.value).toBe("meeting")
})

test("search says when nothing matches and Escape clears it before closing", async () => {
  await openAvailableTools()
  const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Search available tools" })
  search.focus()
  fireEvent.input(search, { target: { value: "zzzz" } })
  expect(await screen.findByRole("heading", { name: "No matches" })).toBeTruthy()
  fireEvent.keyDown(search, { key: "Escape" })
  await waitFor(() => expect(search.value).toBe(""))
  expect(screen.getByRole("tab", { name: "Available tools" })).toBeTruthy()
  fireEvent.keyDown(search, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Available tools" })).toBeNull())
})

test("only configured connectors are listed and selecting one prepares a draft", async () => {
  const loftd = createTestLoftd({ delayScale: 0 })
  const status = await loftd.status.get()
  await openAvailableTools({ ...loftd, status: { get: async () => ({
    ...status, connectors: [{ name: "Warehouse", loginUrl: "https://example.org/login" }],
  }) } })
  expect(screen.queryByRole("button", { name: "Routines" })).toBeNull()
  expect(screen.queryByText("Gmail")).toBeNull()
  expect(screen.queryByRole("button", { name: /Add Warehouse/ })).toBeNull()
  expect(screen.getByRole("link", { name: "Sign in to Warehouse" }).getAttribute("href")).toBe("https://example.org/login")
  fireEvent.click(screen.getByRole("button", { name: "Use Warehouse" }))
  await waitFor(() => expect(composer().value).toBe("Use the Warehouse connector to "))
  await waitFor(() => expect(document.activeElement).toBe(composer()))
  fireEvent.click(await screen.findByRole("button", { name: "Skills and connectors" }))
  fireEvent.click(within(await screen.findByRole("region", { name: "Connectors" })).getByRole("button", { name: "Warehouse" }))
  await waitFor(() => expect(composer().value).toBe("Use the Warehouse connector to\n\nUse the Warehouse connector to "))
})

test("a skill prepares a task without submitting it", async () => {
  await openAvailableTools()
  fireEvent.click(await screen.findByRole("button", { name: "Use Meeting notes" }))
  await waitFor(() => expect(composer().value).toBe("/meeting-notes "))
})

test("empty tools and legacy app pins do not advertise integrations", async () => {
  localStorage.setItem(workspaceStorageKey("loftbox:apps:v1", TEST_TENANT), '["gmail"]')
  await openAvailableTools()
  expect(screen.queryByText("Gmail")).toBeNull()
  expect(screen.queryByRole("region", { name: "Connectors" })).toBeNull()
  fireEvent.click(screen.getByRole("tab", { name: "New task" }))
  fireEvent.click(await screen.findByRole("button", { name: "Skills and connectors" }))
  expect(screen.queryByRole("region", { name: "Connectors" })).toBeNull()
})

test("an agent without skills or configured connectors has an honest empty state", async () => {
  render(() => <AvailableTools connectors={[]} commands={[]} onUseConnector={() => undefined} onUseSkill={() => undefined} />)
  expect(await screen.findByRole("heading", { name: "No tools available" })).toBeTruthy()
  expect(screen.getByText(/You can still start a task or use the desktop browser/)).toBeTruthy()
})
