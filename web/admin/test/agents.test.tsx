import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agentsView, agent, createServer, tenant, type Reply, type RequestRecord } from "./fixtures.ts"
import type { AgentRow, OverrideBody } from "../src/http.ts"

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
        const body = JSON.parse(request.body ?? "null") as OverrideBody
        current = { ...current, overrides: [...current.overrides, { tenant: "globex", ...body }] }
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
  const addButton = within(sheet).getByRole("button", { name: "Add override" }) as HTMLButtonElement
  expect(addButton.disabled).toBe(true)
  within(sheet).getByRole("combobox", { name: "Sign-in for new override" }).click()
  const signIn = await screen.findByRole("option", { name: "gateway" })
  signIn.click()
  await waitFor(() => expect(addButton.disabled).toBe(false))
  addButton.click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft/tenants/globex")).toBe(true)
  })
  const add = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/agents/loft/tenants/globex")
  if (!add) throw new Error("no override request")
  expect(JSON.parse(add.body ?? "null")).toEqual({ signIn: "gateway" })
  expect(await within(sheet).findByRole("button", { name: "Remove override for globex" })).toBeTruthy()
  const remove = within(sheet).getByRole("button", { name: "Remove override for acme" }) as HTMLButtonElement
  await waitFor(() => expect(remove.disabled).toBe(false))
  remove.click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/agents/loft/tenants/acme")).toBe(true)
  })
  await waitFor(() => {
    expect(within(sheet).queryByRole("button", { name: "Remove override for acme" })).toBeNull()
  })
  expect(within(sheet).getByRole("button", { name: "Remove override for globex" })).toBeTruthy()
})

test("agent default tenant access and individual overrides can both be edited", async () => {
  let current = agent({ overrides: [{ tenant: "acme", signIn: "user" }] })
  const server = agentsServer(
    () => current,
    (request) => {
      if (request.method === "PUT" && request.url === "/api/admin/agents/loft") {
        current = { ...current, policy: JSON.parse(request.body ?? "null") as AgentRow["policy"] }
        return { body: current }
      }
      if (request.method === "PUT" && request.url === "/api/admin/agents/loft/tenants/acme") {
        const override = JSON.parse(request.body ?? "null") as OverrideBody
        current = { ...current, overrides: [{ tenant: "acme", ...override }] }
        return { body: current }
      }
      if (request.method === "DELETE" && request.url === "/api/admin/agents/loft/tenants/acme") {
        current = { ...current, overrides: [] }
        return { status: 204 }
      }
      return undefined
    },
  )
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Agents" })
  screen.getByRole("button", { name: "Open Loft" }).click()
  const sheet = await screen.findByRole("dialog", { name: "Loft" })
  within(sheet).getByRole("combobox", { name: "Tenant access for Loft" }).click()
  const selected = await screen.findByRole("option", { name: "Selected tenants" })
  selected.click()
  const globex = await within(sheet).findByRole("checkbox", { name: "Allow globex to use Loft by default" })
  globex.click()
  const save = within(sheet).getByRole("button", { name: "Save tenant access" }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  save.click()
  await waitFor(() => expect(current.policy).toEqual({ tenants: ["globex"], signIn: "gateway" }))
  const access = within(sheet).getByRole("combobox", { name: "Access override for acme" }) as HTMLButtonElement
  await waitFor(() => expect(access.disabled).toBe(false))
  access.click()
  const disabled = await screen.findByRole("option", { name: "Disabled" })
  disabled.click()
  await waitFor(() => expect(current.overrides).toEqual([{ tenant: "acme", enabled: false, signIn: "user" }]))
  await waitFor(() => expect(within(sheet).getByRole("combobox", { name: "Access override for acme" }).textContent).toContain("Disabled"))
  const signIn = within(sheet).getByRole("combobox", { name: "Sign-in override for acme" }) as HTMLButtonElement
  await waitFor(() => expect(signIn.disabled).toBe(false))
  signIn.click()
  const inherit = await screen.findByRole("option", { name: "Inherit sign-in" })
  inherit.click()
  await waitFor(() => expect(current.overrides).toEqual([{ tenant: "acme", enabled: false }]))
  await waitFor(() => expect(within(sheet).getByRole("combobox", { name: "Sign-in override for acme" }).textContent).toContain("Inherit sign-in"))
  await waitFor(() => expect((within(sheet).getByRole("combobox", { name: "Access override for acme" }) as HTMLButtonElement).disabled).toBe(false))
  within(sheet).getByRole("combobox", { name: "Access override for acme" }).click()
  const inheritAccess = await screen.findByRole("option", { name: "Inherit access" })
  inheritAccess.click()
  await waitFor(() => expect(current.overrides).toEqual([]))
  await waitFor(() => expect(within(sheet).queryByRole("button", { name: "Remove override for acme" })).toBeNull())
})
