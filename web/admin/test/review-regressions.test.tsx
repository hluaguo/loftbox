import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, inject, test } from "vitest"
import { createAgent } from "@ui-sdk/solid/agent"
import { ModelsPage } from "../src/pages/models.tsx"
import { EgressPage } from "../src/pages/egress.tsx"
import { TenantsPage } from "../src/pages/tenants.tsx"
import { createAdminApi } from "../src/http.ts"
import { App } from "../src/app.tsx"
import type { EgressPolicy, GatewayDefaults, GatewayKey, GatewayModel } from "../src/http.ts"
import {
  agent,
  agentsView,
  createServer,
  egressPolicy,
  gatewayDefaults,
  gatewayKey,
  gatewayModel,
  gatewayRequest,
  tenant,
} from "./fixtures.ts"

type ModelsState = {
  models: GatewayModel[]
  defaults: GatewayDefaults
  tools: Record<string, number>
  keys: GatewayKey[]
}

const me = { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" }

function modelsState(overrides: Partial<ModelsState> = {}): ModelsState {
  return {
    models: [gatewayModel()],
    defaults: gatewayDefaults(),
    tools: { web_search: 0.01 },
    keys: [gatewayKey()],
    ...overrides,
  }
}

function contracts(state: ModelsState) {
  return createServer((request) => {
    if (request.url === "/api/me") return { body: me }
    if (request.url === "/api/admin/tenants") return { body: [tenant()] }
    if (request.url === "/api/admin/gateway/models") return { body: state.models }
    if (request.url === "/api/admin/gateway/defaults") {
      if (request.method === "GET") return { body: state.defaults }
      const body = JSON.parse(request.body ?? "null") as GatewayDefaults
      if ((body.allowedHostedTools ?? []).some((tool) => !(tool in state.tools))) {
        return { status: 400, body: { error: "hosted tool requires a price before it can be allowed" } }
      }
      state.defaults = body
      return { body }
    }
    if (request.url === "/api/admin/gateway/hosted-tools") return { body: state.tools }
    if (request.url === "/api/admin/gateway/keys") return { body: state.keys }
    const price = request.url.match(/^\/api\/admin\/gateway\/prices\/(.+)$/)
    if (price && request.method === "DELETE") {
      state.models = state.models.filter((model) => model.id !== decodeURIComponent(price[1] ?? ""))
      return { status: 204 }
    }
    const tool = request.url.match(/^\/api\/admin\/gateway\/hosted-tools\/(.+)$/)
    if (tool && request.method === "DELETE") {
      delete state.tools[tool[1] ?? ""]
      return { status: 204 }
    }
    if (request.url === "/api/admin/gateway/keys/acme" && request.method === "PATCH") {
      const body = JSON.parse(request.body ?? "null") as Partial<GatewayKey>
      if (body.allowedModels?.some((id) => !state.models.some((model) => model.id === id && !!model.cost))) {
        return { status: 400, body: { error: "model is not served with a price" } }
      }
      state.keys = state.keys.map((key) => ({ ...key, ...body }))
      return { body: state.keys[0] }
    }
    return { status: 404, body: { error: "not found" } }
  })
}

test("retiring an override-only model does not strand other tenant entitlements", async () => {
  window.history.replaceState({}, "", "/admin/models")
  const state = modelsState({
    models: [gatewayModel(), gatewayModel({ id: "retired-model" })],
    keys: [gatewayKey({ allowedModels: ["retired-model"] })],
  })
  const server = contracts(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Remove the price for retired-model" }).click()
  await screen.findByText("Remove the price for retired-model?")
  screen.getByRole("button", { name: "Remove" }).click()
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open retired-model" })).toBeNull())
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).click()
  const patch = await waitFor(() => {
    const found = server.calls.find((call) => call.method === "PATCH" && call.url === "/api/admin/gateway/keys/acme")
    expect(found).toBeTruthy()
    return found
  })
  const error = "Couldn't change the models for acme."
  await waitFor(() => expect(!!within(sheet).queryByText(error) || within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).getAttribute("aria-checked") === "true").toBe(true))
  expect({
    submitted: JSON.parse(patch?.body ?? "null"),
    stored: state.keys[0]?.allowedModels,
    checked: within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).getAttribute("aria-checked"),
    error: within(sheet).queryByText(error)?.textContent ?? null,
  }).toMatchObject({ stored: expect.arrayContaining(["claude-sonnet-4"]), checked: "true", error: null })
})

test("removing a hosted-tool price does not prevent an ordinary default budget edit", async () => {
  window.history.replaceState({}, "", "/admin/models")
  const state = modelsState({ defaults: gatewayDefaults({ allowedHostedTools: ["web_search"] }) })
  const server = contracts(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  const defaults = screen.getByRole("region", { name: "Defaults" })
  within(defaults).getByRole("button", { name: "Remove the price for Web search" }).click()
  await within(defaults).findByText("Remove the price for Web search?")
  within(defaults).getByRole("button", { name: "Remove" }).click()
  await within(defaults).findByRole("button", { name: "Price of Web search, No price" })
  within(defaults).getByRole("button", { name: "Default budget, $10" }).click()
  const input = await within(defaults).findByRole("textbox", { name: "Default budget" })
  fireEvent.input(input, { target: { value: "25" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("25"))
  fireEvent.keyDown(input, { key: "Enter" })
  const put = await waitFor(() => {
    const found = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/gateway/defaults")
    expect(found).toBeTruthy()
    return found
  })
  await waitFor(() => expect(within(defaults).queryByRole("textbox", { name: "Default budget" })).toBeNull())
  expect({
    submitted: JSON.parse(put?.body ?? "null"),
    storedBudget: state.defaults.budgetUsd,
    display: within(defaults).getByRole("button", { name: /^Default budget,/ }).textContent,
    error: within(defaults).queryByText("Couldn't save the default budget.")?.textContent ?? null,
  }).toMatchObject({ storedBudget: 25, display: "$25", error: null })
})

function shippedModel(id: string) {
  const model = inject("catalogModels").find((item) => item.id === id)
  if (!model?.cost) throw new Error("priced model absent from shipped catalog")
  return { ...model, cost: model.cost }
}

test("the model overview exposes the shipped tier pricing threshold and rates", async () => {
  window.history.replaceState({}, "", "/admin/models")
  const model = shippedModel("claude-haiku-5-5")
  const tier = model.cost.tiers?.[0]
  if (!tier) throw new Error("expected a tier in shipped catalog")
  const server = contracts(modelsState({ models: [model] }))
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  expect(within(table).getByRole("button", { name: /^Output price for claude-haiku-5-5,/ })).toBeTruthy()
  screen.getByRole("button", { name: "Open claude-haiku-5-5" }).click()
  const sheet = await screen.findByRole("dialog", { name: model.name ?? model.id })
  const threshold = `Above ${tier.inputTokensAbove.toLocaleString("en-US")} prompt tokens`
  expect(within(sheet).getByText(threshold)).toBeTruthy()
  expect(within(sheet).getByRole("button", { name: `${threshold} output rate, $${tier.output}` })).toBeTruthy()
})

test("the shipped fractional token rate is not rounded into a different price", async () => {
  window.history.replaceState({}, "", "/admin/models")
  const model = shippedModel("gpt-4o-mini")
  const server = contracts(modelsState({ models: [model] }))
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  const rate = within(table).getByRole("button", { name: /^Input price for gpt-4o-mini,/ })
  expect({ shipped: model.cost.input, visible: rate.textContent }).toMatchObject({ visible: "$" + model.cost.input })
})

test("the all-time activity filter discloses its cap and lets the operator see older rows", async () => {
  window.history.replaceState({}, "", "/admin/activity")
  const total = 101
  const records = Array.from({ length: total }, (_, index) => gatewayRequest({
    id: "req-" + index,
    ts: new Date(Date.now() - (index + 1) * 1_000).toISOString(),
    model: index === total - 1 ? "oldest-audit-record" : "audit-model-" + index,
  }))
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: me }
    if (request.url.startsWith("/api/admin/gateway/requests")) {
      const query = new URL(request.url, "http://admin.test").searchParams
      const since = query.get("since")
      const limit = Number(query.get("limit") ?? "100")
      return { body: records.filter((row) => since === null || Date.parse(row.ts) >= Number(since) * 1_000).slice(0, limit) }
    }
    if (request.url.startsWith("/api/admin/egress-audit") || request.url.startsWith("/api/admin/events")) return { body: [] }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Requests" })
  screen.getByRole("combobox", { name: "Time range" }).click()
  const all = await screen.findByRole("option", { name: "All time" })
  all.click()
  await waitFor(() => expect(screen.queryByRole("option", { name: "All time" })).toBeNull())
  await waitFor(() => expect(server.calls.some((call) => call.url === "/api/admin/gateway/requests")).toBe(true))
  const table = await screen.findByRole("table", { name: "Requests" })
  expect(table.querySelectorAll("tbody tr")).toHaveLength(100)
  expect(screen.getByText(/Showing the latest 100 available records/)).toBeTruthy()
  screen.getByRole("button", { name: "Load older records" }).click()
  expect(await screen.findByText("oldest-audit-record")).toBeTruthy()
  expect(screen.getByRole("table", { name: "Requests" }).querySelectorAll("tbody tr")).toHaveLength(total)
  expect(server.calls.some((call) => call.url === "/api/admin/gateway/requests?limit=200")).toBe(true)
})

test("removing one duplicate benign display row affects only that selected row", async () => {
  window.history.replaceState({}, "", "/admin/egress")
  let state = egressPolicy({ rules: [
    { host: "placeholder.example.test", action: "allow" },
    { host: "placeholder.example.test", action: "allow" },
  ] })
  const server = createServer((request) => {
    if (request.url === "/api/me") return { body: me }
    if (request.url === "/api/admin/agents") return { body: agentsView([agent()]) }
    if (request.url === "/api/admin/gateway/egress" && request.method === "GET") return { body: state }
    if (request.url === "/api/admin/gateway/egress" && request.method === "PUT") {
      const body = JSON.parse(request.body ?? "null") as Pick<EgressPolicy, "mode" | "rules">
      state = { ...state, ...body }
      return { body }
    }
    return { status: 404, body: { error: "not found" } }
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Egress rules" })
  const first = within(table).getAllByRole("button", { name: "Remove placeholder.example.test" })[0]
  if (!first) throw new Error("no duplicate row")
  first.click()
  await screen.findAllByText("Remove placeholder.example.test?")
  const confirmed = within(table).getAllByText("Remove placeholder.example.test?").length
  const remove = within(table).getAllByRole("button", { name: "Remove" })[0]
  if (!remove) throw new Error("no confirmation")
  remove.click()
  await waitFor(() => expect(server.calls.some((call) => call.url === "/api/admin/gateway/egress" && call.method === "PUT")).toBe(true))
  expect({ confirmationRows: confirmed, remainingRows: state.rules.length }).toEqual({ confirmationRows: 1, remainingRows: 1 })
})

async function editText(label: RegExp, inputName: string, value: string) {
  fireEvent.click(await screen.findByRole("button", { name: label }))
  const input = await screen.findByRole("textbox", { name: inputName })
  fireEvent.input(input, { target: { value } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe(value))
  fireEvent.keyDown(input, { key: "Enter" })
}

test("parallel edits of model name and description retain both changes", async () => {
  const model = gatewayModel({ id: "example-model", name: "Old name", description: "Old description" })
  let persisted = model
  const requests: { body: GatewayModel, reply: ReturnType<typeof Promise.withResolvers<GatewayModel>> }[] = []
  const api = {
    ...createAdminApi(),
    gatewayModels: async () => [model],
    gatewayDefaults: async () => gatewayDefaults(),
    hostedTools: async () => ({}),
    keys: async () => [],
    tenants: async () => [],
    saveModel: (body: GatewayModel) => {
      const reply = Promise.withResolvers<GatewayModel>()
      requests.push({ body, reply })
      return reply.promise
    },
  }
  render(() => <ModelsPage api={api} />)
  await editText(/^Name for example-model,/, "Name for example-model", "New name")
  await waitFor(() => expect(requests).toHaveLength(1))
  await editText(/^Description for example-model,/, "Description for example-model", "New description")
  expect(requests).toHaveLength(1)
  const first = requests[0]
  if (!first) throw new Error("missing first save")
  persisted = first.body
  first.reply.resolve(persisted)
  await waitFor(() => expect(requests).toHaveLength(2))
  const second = requests[1]
  if (!second) throw new Error("missing second save")
  persisted = second.body
  second.reply.resolve(persisted)
  expect(persisted).toMatchObject({ name: "New name", description: "New description" })
})

test("a mode change while a rule save is pending retains the added rule", async () => {
  const initial = egressPolicy()
  let persisted: Pick<EgressPolicy, "mode" | "rules"> = initial
  const requests: { body: Pick<EgressPolicy, "mode" | "rules">, reply: ReturnType<typeof Promise.withResolvers<Pick<EgressPolicy, "mode" | "rules">>> }[] = []
  const api = {
    ...createAdminApi(),
    egress: async () => initial,
    agents: async () => agentsView([agent()]),
    saveEgress: (body: Pick<EgressPolicy, "mode" | "rules">) => {
      const reply = Promise.withResolvers<Pick<EgressPolicy, "mode" | "rules">>()
      requests.push({ body, reply })
      return reply.promise
    },
  }
  render(() => <EgressPage api={api} />)
  await screen.findByRole("radiogroup", { name: "Egress mode" })
  await waitFor(() => expect((screen.getByRole("button", { name: "Add rule" }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole("button", { name: "Add rule" }))
  const input = await screen.findByRole("textbox", { name: "New rule host" })
  fireEvent.input(input, { target: { value: "example.test" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("example.test"))
  fireEvent.click(screen.getByRole("button", { name: "Add" }))
  await waitFor(() => expect(requests).toHaveLength(1))
  fireEvent.click(screen.getByRole("radio", { name: "allowlist" }))
  expect(requests).toHaveLength(1)
  const first = requests[0]
  if (!first) throw new Error("missing first save")
  persisted = first.body
  first.reply.resolve(persisted)
  await waitFor(() => expect(requests).toHaveLength(2))
  const second = requests[1]
  if (!second) throw new Error("missing second save")
  persisted = second.body
  second.reply.resolve(persisted)
  expect(persisted).toEqual({ mode: "allowlist", rules: [{ host: "example.test", action: "allow" }] })
})

const bridge = createAgent()
test("the tenant details button is discoverable through ui-sdk", async () => {
  render(() => <TenantsPage api={{ ...createAdminApi(), tenants: async () => [tenant()] }} />)
  expect(await screen.findByRole("button", { name: "Open acme" })).toBeTruthy()
  expect(bridge.snapshot().filter(entry => !entry.offPage).map(entry => entry.label)).toContain("Open acme")
})
