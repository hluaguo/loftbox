import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { createServer, egressLine, gatewayRequest, vmEvent } from "./fixtures.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/activity")
})

const endpoints = ["/api/admin/gateway/requests", "/api/admin/egress-audit", "/api/admin/events"] as const

function sinceOf(url: string): number | null {
  const raw = new URL(url, "http://admin.test").searchParams.get("since")
  return raw === null ? null : Number(raw)
}

function insideRange<T extends { ts: string }>(rows: readonly T[], url: string): T[] {
  const since = sinceOf(url)
  return since === null ? [...rows] : rows.filter((row) => Date.parse(row.ts) >= since * 1000)
}

function activityServer() {
  const old = new Date(Date.now() - 2 * 3_600_000).toISOString()
  const requestRows = [gatewayRequest({ ts: old })]
  const auditRows = [egressLine({ ts: old })]
  const eventRows = [vmEvent({ ts: old })]
  return createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url.startsWith("/api/admin/gateway/requests")) return { body: insideRange(requestRows, request.url) }
    if (request.url.startsWith("/api/admin/egress-audit")) return { body: insideRange(auditRows, request.url) }
    if (request.url.startsWith("/api/admin/events")) return { body: insideRange(eventRows, request.url) }
    return { status: 404, body: { error: "not found" } }
  })
}

async function chooseRange(label: string) {
  screen.getByRole("combobox", { name: "Time range" }).click()
  const option = await screen.findByRole("option", { name: label })
  option.click()
  await waitFor(() => expect(screen.queryByRole("option", { name: label })).toBeNull())
}

test("activity sends the range it shows to all three endpoints and follows it", async () => {
  const server = activityServer()
  render(() => <App api={server.api} />)
  const requests = await screen.findByRole("table", { name: "Requests" })
  expect(within(requests).getByText("claude-sonnet-4")).toBeTruthy()
  expect(within(requests).getByText("$0.01")).toBeTruthy()

  for (const endpoint of endpoints) {
    const calls = server.calls.filter((call) => call.url.startsWith(endpoint))
    const last = calls[calls.length - 1]
    if (!last) throw new Error(`no ${endpoint} call`)
    expect(sinceOf(last.url)).toBeCloseTo(Math.floor((Date.now() - 86_400_000) / 1000), -1)
  }

  await chooseRange("Last hour")
  expect(await screen.findByText("No requests in the last hour.")).toBeTruthy()
  for (const endpoint of endpoints) {
    const calls = server.calls.filter((call) => call.url.startsWith(endpoint))
    const last = calls[calls.length - 1]
    if (!last) throw new Error(`no ${endpoint} call`)
    expect(sinceOf(last.url)).toBeCloseTo(Math.floor((Date.now() - 3_600_000) / 1000), -1)
  }

  await chooseRange("Last 7 days")
  expect(await screen.findByRole("table", { name: "Requests" })).toBeTruthy()
  for (const endpoint of endpoints) {
    const calls = server.calls.filter((call) => call.url.startsWith(endpoint))
    const last = calls[calls.length - 1]
    if (!last) throw new Error(`no ${endpoint} call`)
    expect(sinceOf(last.url)).toBeCloseTo(Math.floor((Date.now() - 604_800_000) / 1000), -1)
  }

  await chooseRange("All time")
  for (const endpoint of endpoints) {
    await waitFor(() => {
      const calls = server.calls.filter((call) => call.url.startsWith(endpoint))
      const last = calls[calls.length - 1]
      if (!last) throw new Error(`no ${endpoint} call`)
      expect(sinceOf(last.url)).toBeNull()
    })
  }
  expect(await screen.findByRole("table", { name: "Requests" })).toBeTruthy()
})

test("activity filters by kind and opens the raw record", async () => {
  const server = activityServer()
  render(() => <App api={server.api} />)
  const requests = await screen.findByRole("table", { name: "Requests" })
  expect(within(requests).getByText("claude-sonnet-4")).toBeTruthy()
  expect(screen.queryByText("api.example.com")).toBeNull()
  expect(screen.queryByText("started")).toBeNull()

  const kinds = screen.getByRole("radiogroup", { name: "Activity kind" })
  within(kinds).getByRole("radio", { name: "Egress" }).click()
  const egress = await screen.findByRole("table", { name: "Egress decisions" })
  expect(within(egress).getByText("api.example.com")).toBeTruthy()
  expect(screen.queryByText("claude-sonnet-4")).toBeNull()

  screen.getByRole("button", { name: "Open api.example.com" }).click()
  const sheet = await screen.findByRole("dialog", { name: "api.example.com" })
  expect(sheet.textContent).toContain('"bytes_up": 5')
  expect(sheet.textContent).toContain('"identity": "loft"')
  within(sheet).getByRole("button", { name: "Close api.example.com" }).click()
  expect(await screen.findByRole("table", { name: "Egress decisions" })).toBeTruthy()

  within(kinds).getByRole("radio", { name: "VM events" }).click()
  const events = await screen.findByRole("table", { name: "VM events" })
  expect(within(events).getByText("started")).toBeTruthy()
  expect(within(events).getByText("slot 2")).toBeTruthy()
  expect(screen.queryByText("api.example.com")).toBeNull()
})
