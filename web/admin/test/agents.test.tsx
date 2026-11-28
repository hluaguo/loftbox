import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agentsView, agent, createServer, tenant, type Reply, type RequestRecord } from "./fixtures.ts"
import type { AgentRow } from "../src/http.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/agents")
})

function agentsServer(current: () => AgentRow, extra?: (request: RequestRecord) => Reply | undefined) {
  return createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") {
      return {
        body: [tenant(), tenant({ id: "globex", name: "globex", email: "globex@corp.test" })],
      }
    }
    if (request.url === "/api/admin/agents" && request.method === "GET") return { body: agentsView([current()]) }
    return extra?.(request) ?? { status: 404, body: { error: "not found" } }
  })
}

test("agents render their sign-in mode and a save patches it", async () => {
  let current = agent()
  const server = agentsServer(
    () => current,
    (request) => {
      if (request.url !== "/api/admin/agents/loft" || request.method !== "PUT") return undefined
      const policy = JSON.parse(request.body ?? "null") as AgentRow["policy"]
      current = { ...current, policy }
      return { body: current }
    },
  )
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Agents" })
  const group = screen.getByRole("radiogroup", { name: "Sign-in mode for Loft" })
  expect(within(group).getByRole("radio", { name: "gateway" }).getAttribute("aria-checked")).toBe("true")
  within(group).getByRole("radio", { name: "user" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft")).toBe(true)
  })
  const save = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft")
  if (!save) throw new Error("no agent save request")
  expect(JSON.parse(save.body ?? "null")).toEqual({ tenants: "all", signIn: "user" })
  await waitFor(() => {
    expect(within(group).getByRole("radio", { name: "user" }).getAttribute("aria-checked")).toBe("true")
  })
  expect(screen.getByText("All tenants")).toBeTruthy()
})

test("a failed sign-in save restores the previous mode and says so once", async () => {
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") return { body: [tenant()] }
    if (request.url === "/api/admin/agents" && request.method === "GET") return { body: agentsView([agent()]) }
    if (request.url === "/api/admin/agents/loft" && request.method === "PUT") {
      return { status: 500, body: { error: "save failed" } }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Agents" })
  const group = screen.getByRole("radiogroup", { name: "Sign-in mode for Loft" })
  within(group).getByRole("radio", { name: "user" }).click()
  expect(await screen.findByText("Couldn't save sign-in for Loft.")).toBeTruthy()
  expect(screen.getAllByText("Couldn't save sign-in for Loft.").length).toBe(1)
  await waitFor(() => {
    expect(within(group).getByRole("radio", { name: "gateway" }).getAttribute("aria-checked")).toBe("true")
  })
})

test("a tenant override is listed, added and removed from the agent sheet", async () => {
  let current = agent({ overrides: [{ tenant: "acme", signIn: "user" }] })
  const server = agentsServer(
    () => current,
    (request) => {
      if (request.url === "/api/admin/agents/loft/tenants/globex" && request.method === "PUT") {
        current = { ...current, overrides: [...current.overrides, { tenant: "globex", signIn: "gateway" }] }
        return { body: current }
      }
      if (request.url === "/api/admin/agents/loft/tenants/acme" && request.method === "DELETE") {
        current = { ...current, overrides: current.overrides.filter((override) => override.tenant !== "acme") }
        return { status: 204 }
      }
      return undefined
    },
  )
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Agents" })
  screen.getByRole("button", { name: "Open Loft" }).click()
  const sheet = await screen.findByRole("dialog", { name: "Loft" })
  expect(within(sheet).getByRole("button", { name: "Remove override for acme" })).toBeTruthy()
  expect(within(sheet).getByText("acme")).toBeTruthy()
  expect(within(sheet).getByText("user")).toBeTruthy()
  within(sheet).getByRole("button", { name: "Add override" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft/tenants/globex")).toBe(true)
  })
  const add = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft/tenants/globex")
  if (!add) throw new Error("no override request")
  expect(JSON.parse(add.body ?? "null")).toEqual({ enabled: true, signIn: "gateway" })
  expect(await within(sheet).findByRole("button", { name: "Remove override for globex" })).toBeTruthy()
  within(sheet).getByRole("button", { name: "Remove override for acme" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/agents/loft/tenants/acme")).toBe(true)
  })
  await waitFor(() => {
    expect(within(sheet).queryByRole("button", { name: "Remove override for acme" })).toBeNull()
  })
  expect(within(sheet).getByRole("button", { name: "Remove override for globex" })).toBeTruthy()
})
