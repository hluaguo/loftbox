import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agent, agentsView, createServer, egressPolicy } from "./fixtures.ts"
import type { EgressPolicy } from "../src/http.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/egress")
})

function egressServer(initial: EgressPolicy) {
  let state = initial
  return createServer((request) => {
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/agents") return { body: agentsView([agent()]) }
    if (request.url === "/api/admin/gateway/egress" && request.method === "GET") return { body: state }
    if (request.url === "/api/admin/gateway/egress" && request.method === "PUT") {
      const body = JSON.parse(request.body ?? "null") as Pick<EgressPolicy, "mode" | "rules">
      state = { ...state, mode: body.mode, rules: body.rules }
      return { body: { mode: state.mode, rules: state.rules } }
    }
    return { status: 404, body: { error: "not found" } }
  })
}

test("the egress mode saves and a rule is added and removed in place", async () => {
  const server = egressServer(egressPolicy({ rules: [{ host: "api.example.com", action: "deny" }] }))
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Egress rules" })
  expect(within(table).getByText("api.example.com")).toBeTruthy()
  expect(within(table).getByText("Every agent")).toBeTruthy()
  expect(screen.getByText("Unmatched public hosts are allowed.")).toBeTruthy()

  const modes = screen.getByRole("radiogroup", { name: "Egress mode" })
  within(modes).getByRole("radio", { name: "allowlist" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/egress")).toBe(true)
  })
  const modeSave = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/gateway/egress")
  if (!modeSave) throw new Error("no egress save")
  expect(JSON.parse(modeSave.body ?? "null")).toEqual({
    mode: "allowlist",
    rules: [{ host: "api.example.com", action: "deny" }],
  })
  expect(await screen.findByText("Unmatched public hosts are denied.")).toBeTruthy()

  screen.getByRole("button", { name: "Add rule" }).click()
  const host = await screen.findByRole("textbox", { name: "New rule host" })
  fireEvent.input(host, { target: { value: "block.test" } })
  await waitFor(() => expect((host as HTMLInputElement).value).toBe("block.test"))
  fireEvent.keyDown(host, { key: "Enter" })
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/egress" && call !== modeSave)).toBe(true)
  })
  const add = server.calls.filter((call) => call.method === "PUT" && call.url === "/api/admin/gateway/egress")[1]
  if (!add) throw new Error("no rule add")
  expect(JSON.parse(add.body ?? "null")).toEqual({
    mode: "allowlist",
    rules: [
      { host: "api.example.com", action: "deny" },
      { host: "block.test", action: "allow" },
    ],
  })
  expect(await within(table).findByText("block.test")).toBeTruthy()
  expect(screen.queryByRole("textbox", { name: "New rule host" })).toBeNull()

  const before = server.calls.length
  screen.getByRole("button", { name: "Remove block.test" }).click()
  expect(await screen.findByText("Remove block.test?")).toBeTruthy()
  expect(server.calls.length).toBe(before)
  within(table).getByRole("button", { name: "Remove" }).click()
  await waitFor(() => {
    expect(screen.queryByText("Remove block.test?")).toBeNull()
  })
  const remove = server.calls.filter((call) => call.method === "PUT" && call.url === "/api/admin/gateway/egress")[2]
  if (!remove) throw new Error("no rule remove")
  expect(JSON.parse(remove.body ?? "null")).toEqual({
    mode: "allowlist",
    rules: [{ host: "api.example.com", action: "deny" }],
  })
  expect(within(table).queryByText("block.test")).toBeNull()
  expect(within(table).getByText("api.example.com")).toBeTruthy()
})

test("an existing egress rule can be edited atomically and protected hosts are visible", async () => {
  const server = egressServer(egressPolicy({ rules: [{ host: "docs.example.test", action: "allow", agent: "loft" }, { host: "other.example.test", action: "deny" }] }))
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Egress rules" })
  expect(screen.getByText("api.anthropic.com")).toBeTruthy()
  within(table).getByRole("button", { name: "Edit docs.example.test" }).click()
  let input = await screen.findByRole("textbox", { name: "Edit rule host" }) as HTMLInputElement
  expect(input.value).toBe("docs.example.test")
  fireEvent.input(input, { target: { value: "changed.example.test" } })
  screen.getByRole("button", { name: "Cancel" }).click()
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Edit rule host" })).toBeNull())
  expect(server.calls.some((call) => call.method === "PUT")).toBe(false)
  within(table).getByRole("button", { name: "Edit docs.example.test" }).click()
  input = await screen.findByRole("textbox", { name: "Edit rule host" }) as HTMLInputElement
  fireEvent.input(input, { target: { value: "changed.example.test" } })
  await waitFor(() => expect(input.value).toBe("changed.example.test"))
  const save = await screen.findByRole("button", { name: "Save rule" })
  save.click()
  await waitFor(() => expect(within(table).getByText("changed.example.test")).toBeTruthy())
  const saves = server.calls.filter((call) => call.method === "PUT")
  expect(saves).toHaveLength(1)
  expect(JSON.parse(saves[0]?.body ?? "null")).toEqual({ mode: "denylist", rules: [{ host: "changed.example.test", action: "allow", agent: "loft" }, { host: "other.example.test", action: "deny" }] })
})
