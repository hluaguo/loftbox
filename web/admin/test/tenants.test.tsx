import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agentsView, agent, createServer, tenant } from "./fixtures.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/tenants")
})

test("tenants render with their state, spend, budget, slot and last seen", async () => {
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") {
      return {
        body: [
          tenant(),
          tenant({
            id: "globex",
            name: "globex",
            provider: "GitHub",
            email: "globex@corp.test",
            suspended: true,
            lastSeen: "0001-01-01T00:00:00Z",
            vm: { state: "stopped" },
            spentUsd: 0,
            budgetUsd: 5,
          }),
        ],
      }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Tenants" })
  expect(within(table).getByText("acme")).toBeTruthy()
  expect(within(table).getByText("Google")).toBeTruthy()
  expect(within(table).getByText("Running")).toBeTruthy()
  expect(within(table).getByText("2")).toBeTruthy()
  expect(within(table).getByText("$3.10 of $10")).toBeTruthy()
  expect(within(table).getByText("3d ago")).toBeTruthy()
  expect(within(table).getByText("globex")).toBeTruthy()
  expect(within(table).getByText("Suspended")).toBeTruthy()
  expect(within(table).getByText("$0.00 of $5")).toBeTruthy()
  expect(within(table).getByText("N/A")).toBeTruthy()
})

test("tenant filters and refresh preserve the selected record and distinguish unavailable spend", async () => {
  let first = tenant({ name: "Alex", email: "alex@corp.test", spentUsd: null, budgetUsd: null, keyActive: false, keyStatus: "unavailable", vm: { state: "queued", queuePosition: 1 } })
  const second = tenant({ id: "globex", name: "Jordan", email: "jordan@corp.test", suspended: true, vm: { state: "stopped" }, keyActive: false, keyStatus: "disabled" })
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", role: "admin", name: "Alex", email: "alex@corp.test" } }
    if (request.url === "/api/admin/tenants") return { body: [first, second] }
    return { status: 404 }
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Tenants" })
  expect(within(table).getByText("Gateway unavailable")).toBeTruthy()
  expect(within(table).queryByText("$0.00 of $0")).toBeNull()
  const search = screen.getByRole("textbox", { name: "Search tenants" })
  fireEvent.input(search, { target: { value: "alex@corp" } })
  await waitFor(() => expect(within(table).queryByText("Jordan")).toBeNull())
  fireEvent.input(search, { target: { value: "" } })
  screen.getByRole("combobox", { name: "Tenant state" }).click()
  const queued = await screen.findByRole("option", { name: "Queued" })
  queued.click()
  await waitFor(() => expect(within(table).queryByText("Jordan")).toBeNull())
  screen.getByRole("button", { name: "Open Alex" }).click()
  const sheet = await screen.findByRole("dialog", { name: "Alex" })
  expect(within(sheet).getByText("Gateway unavailable")).toBeTruthy()
  first = { ...first, spentUsd: 2, budgetUsd: 10, keyActive: true, keyStatus: "active" }
  within(sheet).getByRole("button", { name: "Refresh tenant" }).click()
  await waitFor(() => expect(within(sheet).getByText("$2.00")).toBeTruthy())
  expect(screen.getByRole("dialog", { name: "Alex" })).toBeTruthy()
  expect(within(table).queryByText("Jordan")).toBeNull()
})

test("the tenant drawer shows the reason and position for a queued VM", async () => {
  const reason = "waiting for memory: the host has 1200 MiB available and a slot needs 3840 MiB"
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") return { body: [tenant({ vm: { state: "queued", reason, queuePosition: 3 } })] }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Tenants" })
  screen.getByRole("button", { name: "Open acme" }).click()
  const sheet = await screen.findByRole("dialog", { name: "acme" })
  expect(within(sheet).getByText("Queued")).toBeTruthy()
  expect(within(sheet).getByText(reason)).toBeTruthy()
  expect(within(sheet).getByText("Queue position")).toBeTruthy()
  expect(within(sheet).getByText("3")).toBeTruthy()
})

test("suspend asks first and then posts", async () => {
  let suspended = false
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants" && request.method === "GET") {
      return { body: [tenant({ suspended, vm: { state: suspended ? "stopped" : "running", slot: 2 } })] }
    }
    if (request.url === "/api/admin/tenants/acme/suspend" && request.method === "POST") {
      suspended = true
      return { body: { state: "stopped" } }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Tenants" })
  screen.getByRole("button", { name: "Open acme" }).click()
  const sheet = await screen.findByRole("dialog", { name: "acme" })
  within(sheet).getByRole("button", { name: "Suspend" }).click()
  expect(await within(sheet).findByText("Suspend acme?")).toBeTruthy()
  expect(server.calls.filter((call) => call.method === "POST").length).toBe(0)
  within(sheet).getByRole("button", { name: "Suspend" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "POST" && call.url === "/api/admin/tenants/acme/suspend")).toBe(true)
  })
  await waitFor(() => {
    expect(within(screen.getByRole("table", { name: "Tenants" })).getByText("Suspended")).toBeTruthy()
  })
  expect(server.calls.filter((call) => call.method === "GET" && call.url === "/api/admin/tenants").length).toBeGreaterThan(1)
})

test("delete asks, posts and removes the row", async () => {
  const rows = [tenant(), tenant({ id: "globex", name: "globex", email: "globex@corp.test" })]
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants" && request.method === "GET") return { body: rows }
    if (request.url === "/api/admin/tenants/acme" && request.method === "DELETE") {
      rows.splice(0, 1)
      return { status: 204 }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Tenants" })
  screen.getByRole("button", { name: "Open acme" }).click()
  const sheet = await screen.findByRole("dialog", { name: "acme" })
  within(sheet).getByRole("button", { name: "Delete" }).click()
  expect(await within(sheet).findByText("Delete acme and its data?")).toBeTruthy()
  within(sheet).getByRole("button", { name: "Delete" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/tenants/acme")).toBe(true)
  })
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open acme" })).toBeNull())
  expect(screen.getByRole("button", { name: "Open globex" })).toBeTruthy()
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("a failed load says what failed once and offers Try again", async () => {
  let failed = false
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") {
      if (!failed) {
        failed = true
        return { status: 500, body: { error: "list failed" } }
      }
      return { body: [tenant()] }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  expect(await screen.findByText("Couldn't load tenants.")).toBeTruthy()
  expect(screen.getAllByText("Couldn't load tenants.").length).toBe(1)
  screen.getByRole("button", { name: "Try again" }).click()
  expect(await screen.findByRole("table", { name: "Tenants" })).toBeTruthy()
})

test("a failed tenant action says what failed once and leaves the row as it was", async () => {
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants" && request.method === "GET") return { body: [tenant()] }
    if (request.url === "/api/admin/tenants/acme/stop" && request.method === "POST") {
      return { status: 500, body: { error: "stop failed" } }
    }
    if (request.url === "/api/admin/agents") return { body: agentsView([agent()]) }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Tenants" })
  screen.getByRole("button", { name: "Open acme" }).click()
  const sheet = await screen.findByRole("dialog", { name: "acme" })
  within(sheet).getByRole("button", { name: "Stop" }).click()
  expect(await within(sheet).findByText("Couldn't stop acme.")).toBeTruthy()
  expect(within(sheet).getAllByText("Couldn't stop acme.").length).toBe(1)
  expect(within(screen.getByRole("table", { name: "Tenants" })).getByText("Running")).toBeTruthy()
})

test("an incomplete suspension refreshes the facts and can be retried", async () => {
  let current = tenant()
  let attempts = 0
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "admin", email: "admin@corp.test", role: "admin", name: "Admin" } }
    if (request.url === "/api/admin/tenants") return { body: [current] }
    if (request.url === "/api/admin/tenants/acme/suspend" && request.method === "POST") {
      attempts++
      if (attempts === 1) {
        current = { ...current, suspended: true, vm: { state: "stopped" }, keyStatus: "active" }
        return { status: 500, body: { error: "gateway unavailable" } }
      }
      current = { ...current, keyActive: false, keyStatus: "disabled" }
      return { body: current.vm }
    }
    return { status: 404 }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Tenants" })
  screen.getByRole("button", { name: "Open acme" }).click()
  const sheet = await screen.findByRole("dialog", { name: "acme" })
  within(sheet).getByRole("button", { name: "Suspend" }).click()
  await within(sheet).findByText("Suspend acme?")
  within(sheet).getByRole("button", { name: "Suspend" }).click()
  const retry = await within(sheet).findByRole("button", { name: "Retry suspend" }) as HTMLButtonElement
  await waitFor(() => expect(retry.disabled).toBe(false))
  expect(within(sheet).getByText("Key active")).toBeTruthy()
  expect(within(sheet).getByText("Stopped")).toBeTruthy()
  retry.click()
  await within(sheet).findByText("Key disabled")
  await waitFor(() => expect(within(sheet).queryByRole("button", { name: "Retry suspend" })).toBeNull())
  expect(attempts).toBe(2)
})

test("record detail uses the shared full-viewport modal motion", async () => {
  const server = createServer((request) => request.url === "/api/me"
    ? { body: { email: "admin@corp.test" } }
    : { body: [tenant()] })
  render(() => <App api={server.api} />)
  const opener = await screen.findByRole("button", { name: "Open acme" })
  opener.focus()
  fireEvent.click(opener)
  const dialog = await screen.findByRole("dialog", { name: "acme" })
  expect(dialog.className).toContain("ui-sheet-end")
  const backdrop = document.querySelector('[data-slot="dialog-backdrop"]')
  expect(backdrop?.className).toContain("fixed inset-0")
  expect(backdrop?.className).toContain("ui-dialog-backdrop")
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "acme" })).toBeNull())
})
