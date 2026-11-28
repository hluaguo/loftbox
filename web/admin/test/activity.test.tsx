import { render, screen, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { createServer, egressLine, gatewayRequest, vmEvent } from "./fixtures.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/activity")
})

function activityServer() {
  return createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/gateway/requests") return { body: [gatewayRequest()] }
    if (request.url === "/api/admin/egress-audit") return { body: [egressLine()] }
    if (request.url === "/api/admin/events") return { body: [vmEvent()] }
    return { status: 404, body: { error: "not found" } }
  })
}

test("activity filters by kind and opens the raw record", async () => {
  const server = activityServer()
  render(() => <App api={server.api} />)
  const requests = await screen.findByRole("table", { name: "Requests" })
  expect(within(requests).getByText("claude-sonnet-4")).toBeTruthy()
  expect(within(requests).getByText("$0.01")).toBeTruthy()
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
