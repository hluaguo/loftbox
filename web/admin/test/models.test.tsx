import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { createAgent } from "@ui-sdk/solid/agent"
import { App } from "../src/app.tsx"
import {
  createServer,
  gatewayDefaults,
  gatewayKey,
  gatewayModel,
  tenant,
  type Reply,
  type RequestRecord,
} from "./fixtures.ts"
import type { GatewayDefaults, GatewayKey, GatewayModel } from "../src/http.ts"
import { gatewayHostedTools } from "../src/hosted-tools.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/models")
})

type State = {
  models: GatewayModel[]
  defaults: GatewayDefaults
  tools: Record<string, number>
  keys: GatewayKey[]
}

function modelsServer(state: State, extra?: (request: RequestRecord) => Reply | undefined) {
  return createServer((request) => {
    const custom = extra?.(request)
    if (custom) return custom
    if (request.url === "/api/me") return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    if (request.url === "/api/admin/tenants") return { body: [tenant()] }
    if (request.url === "/api/admin/gateway/models" && request.method === "GET") return { body: state.models }
    if (request.url === "/api/admin/gateway/defaults" && request.method === "GET") return { body: state.defaults }
    if (request.url === "/api/admin/gateway/defaults" && request.method === "PUT") {
      state.defaults = JSON.parse(request.body ?? "null") as GatewayDefaults
      return { body: state.defaults }
    }
    if (request.url === "/api/admin/gateway/hosted-tools" && request.method === "GET") return { body: state.tools }
    if (request.url === "/api/admin/gateway/keys" && request.method === "GET") return { body: state.keys }
    const price = /^\/api\/admin\/gateway\/prices\/(.+)$/.exec(request.url)
    if (price && request.method === "PUT") {
      const model = JSON.parse(request.body ?? "null") as GatewayModel
      state.models = state.models.map((row) => (row.id === model.id ? model : row))
      return { body: model }
    }
    const tool = /^\/api\/admin\/gateway\/hosted-tools\/(.+)$/.exec(request.url)
    if (tool && request.method === "PUT") {
      const body = JSON.parse(request.body ?? "null") as { priceUsd: number }
      if (tool[1]) state.tools = { ...state.tools, [tool[1]]: body.priceUsd }
      return { body: { tool: tool[1], priceUsd: body.priceUsd } }
    }
    const key = /^\/api\/admin\/gateway\/keys\/(.+)$/.exec(request.url)
    if (key && request.method === "PATCH") {
      const body = JSON.parse(request.body ?? "null") as Partial<GatewayKey>
      state.keys = state.keys.map((row) => (row.tenant === key[1] ? { ...row, ...body } : row))
      return { body: state.keys.find((row) => row.tenant === key[1]) }
    }
    return { status: 404, body: { error: "not found" } }
  })
}

function freshState(): State {
  return {
    models: [gatewayModel()],
    defaults: gatewayDefaults(),
    tools: { web_search: 0.01 },
    keys: [gatewayKey()],
  }
}

const bridge = createAgent()

async function choose(label: string, option: string) {
  screen.getByRole("combobox", { name: label }).click()
  const target = await screen.findByRole("option", { name: option })
  target.click()
  await waitFor(() => expect(screen.queryByRole("option", { name: option })).toBeNull())
}

async function enterAmount(scope: HTMLElement, label: string, value: string) {
  const input = await within(scope).findByRole("textbox", { name: label })
  fireEvent.input(input, { target: { value } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe(value))
  fireEvent.keyDown(input, { key: "Enter" })
}

test("new-tenant limits and global period can be edited without any catalog models", async () => {
  const state = freshState()
  state.models = []
  state.defaults.models = []
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  const defaults = await screen.findByRole("region", { name: "Defaults" })
  expect(bridge.snapshot().filter((entry) => !entry.offPage).map((entry) => entry.label)).toContain("Default hourly limit, Off")
  within(defaults).getByRole("button", { name: "Default hourly limit, Off" }).click()
  await within(defaults).findByRole("textbox", { name: "Default hourly limit" })
  const result = await bridge.act({ steps: [{ ref: "Default hourly limit", action: "setValue", args: ["2.5"] }, { ref: "Save Default hourly limit", action: "press" }] })
  expect(result.ok, result.error?.message).toBe(true)
  await waitFor(() => expect(state.defaults.hourlyLimitUsd).toBe(2.5))

  within(defaults).getByRole("button", { name: "Default requests per minute, 60" }).click()
  await enterAmount(defaults, "Default requests per minute", "1.5")
  expect(await within(defaults).findByText("Enter a whole number of at least 1.")).toBeTruthy()
  expect(state.defaults.rpm).toBe(60)
  await enterAmount(defaults, "Default requests per minute", "120")
  await waitFor(() => expect(state.defaults.rpm).toBe(120))

  await choose("Budget reset period", "Weekly")
  expect(state.defaults.budgetReset).toBe("monthly")
  within(defaults).getByRole("button", { name: "Save reset period" }).click()
  await waitFor(() => expect(state.defaults.budgetReset).toBe("weekly"))
  expect(state.defaults).toMatchObject({ budgetUsd: 10, hourlyLimitUsd: 2.5, rpm: 120, models: [] })
  expect(state.keys[0]).toMatchObject({ budgetUsd: 10, hourlyLimitUsd: 0, rpm: 60 })

  const table = await screen.findByRole("table", { name: "Tenant budgets" })
  within(table).getByRole("button", { name: "Budget for acme, $10" }).click()
  await enterAmount(table, "Budget for acme", "40")
  await waitFor(() => expect(state.keys[0]?.budgetUsd).toBe(40))
  expect(state.defaults.budgetUsd).toBe(10)
  within(table).getByRole("button", { name: "Hourly limit for acme, Off" }).click()
  await enterAmount(table, "Hourly limit for acme", "1.25")
  await waitFor(() => expect(state.keys[0]?.hourlyLimitUsd).toBe(1.25))
  within(table).getByRole("button", { name: "Requests per minute for acme, 60" }).click()
  await enterAmount(table, "Requests per minute for acme", "30")
  await waitFor(() => expect(state.keys[0]?.rpm).toBe(30))
  expect(state.keys[0]?.spentUsd).toBe(3.1)
})

test("tier thresholds can be edited, added and removed without changing other rates", async () => {
  const state = freshState()
  const base = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  const first = { inputTokensAbove: 100_000, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }
  const second = { inputTokensAbove: 200_000, input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6 }
  state.models = [gatewayModel({ cost: { ...base, tiers: [first, second] } })]
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  const threshold = "Prompt token threshold above 100,000"
  within(sheet).getByRole("button", { name: `${threshold}, 100,000` }).click()
  await enterAmount(sheet, threshold, "200000")
  expect(await within(sheet).findByText("Couldn't save the threshold. Use a distinct token count.")).toBeTruthy()
  expect(state.models[0]?.cost?.tiers).toEqual([first, second])
  within(sheet).getByRole("button", { name: `${threshold}, 100,000` }).click()
  await enterAmount(sheet, threshold, "250000")
  await waitFor(() => expect(state.models[0]?.cost).toEqual({ ...base, tiers: [second, { ...first, inputTokensAbove: 250_000 }] }))

  within(sheet).getByRole("button", { name: "Add tier" }).click()
  const save = await within(sheet).findByRole("button", { name: "Save tier" }) as HTMLButtonElement
  for (const [label, value] of [["Tier threshold", "50000"], ["Tier input rate", "3.5"], ["Tier output rate", "17"], ["Tier cache read rate", "0.35"]]) {
    fireEvent.input(within(sheet).getByRole("textbox", { name: label }), { target: { value } })
  }
  expect(save.disabled).toBe(true)
  fireEvent.input(within(sheet).getByRole("textbox", { name: "Tier cache write rate" }), { target: { value: "4.2" } })
  await waitFor(() => expect(save.disabled).toBe(false))
  save.click()
  await waitFor(() => expect(state.models[0]?.cost?.tiers?.map((tier) => tier.inputTokensAbove)).toEqual([50_000, 200_000, 250_000]))
  expect(state.models[0]?.cost?.tiers?.[0]).toEqual({ inputTokensAbove: 50_000, input: 3.5, output: 17, cacheRead: 0.35, cacheWrite: 4.2 })
  const removeTier = await within(sheet).findByRole("button", { name: "Remove tier above 50,000 prompt tokens" })
  removeTier.click()
  expect(await within(sheet).findByText("Remove the tier above 50,000 prompt tokens?")).toBeTruthy()
  within(sheet).getByRole("button", { name: "Remove" }).click()
  await waitFor(() => expect(state.models[0]?.cost).toEqual({ ...base, tiers: [second, { ...first, inputTokensAbove: 250_000 }] }))
})

test("a tier rate draft stays with its threshold when another tier is reordered", async () => {
  const state = freshState()
  const base = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  const first = { inputTokensAbove: 100_000, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }
  const second = { inputTokensAbove: 200_000, input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6 }
  state.models = [gatewayModel({ cost: { ...base, tiers: [first, second] } })]
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  const label = "Above 200,000 prompt tokens output rate"
  within(sheet).getByRole("button", { name: `${label}, $25` }).click()
  const draft = await within(sheet).findByRole("textbox", { name: label })
  fireEvent.input(draft, { target: { value: "30" } })
  await waitFor(() => expect((draft as HTMLInputElement).value).toBe("30"))
  const threshold = "Prompt token threshold above 100,000"
  within(sheet).getByRole("button", { name: `${threshold}, 100,000` }).click()
  await enterAmount(sheet, threshold, "250000")
  await within(sheet).findByRole("button", { name: "Remove tier above 250,000 prompt tokens" })
  const moved = await within(sheet).findByRole("textbox", { name: label }) as HTMLInputElement
  expect(moved.value).toBe("30")
  fireEvent.keyDown(moved, { key: "Enter" })
  await waitFor(() => expect(state.models[0]?.cost?.tiers).toEqual([{ ...second, output: 30 }, { ...first, inputTokensAbove: 250_000 }]))
})

test("models render with prices and an inline edit saves", async () => {
  const state = freshState()
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  expect(within(table).getByText("Anthropic")).toBeTruthy()
  expect(within(table).getByText("200K")).toBeTruthy()
  expect(within(table).getByText("$3")).toBeTruthy()
  expect(within(table).getByText("$15")).toBeTruthy()

  screen.getByRole("button", { name: "Input price for claude-sonnet-4, $3" }).click()
  const input = await screen.findByRole("textbox", { name: "Input price for claude-sonnet-4" })
  fireEvent.input(input, { target: { value: "4" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("4"))
  fireEvent.keyDown(input, { key: "Enter" })

  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/prices/claude-sonnet-4")).toBe(true)
  })
  const call = server.calls.find((row) => row.method === "PUT" && row.url === "/api/admin/gateway/prices/claude-sonnet-4")
  if (!call) throw new Error("no price request")
  const body = JSON.parse(call.body ?? "null") as GatewayModel
  expect(body.cost).toEqual({ input: 4, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })
  expect(body.baseUrl).toBe("https://api.anthropic.com")
  await waitFor(() => expect(within(table).getByText("$4")).toBeTruthy())
})

test("the display name is edited in its cell and saved with the rest of the model", async () => {
  const state = freshState()
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  expect(within(table).getByText("Uses the id")).toBeTruthy()
  expect(within(table).getByText("No description")).toBeTruthy()

  screen.getByRole("button", { name: "Name for claude-sonnet-4, Uses the id" }).click()
  const name = await screen.findByRole("textbox", { name: "Name for claude-sonnet-4" })
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.input(name, { target: { value: "Loft Everyday" } })
  await waitFor(() => expect((name as HTMLInputElement).value).toBe("Loft Everyday"))
  fireEvent.keyDown(name, { key: "Enter" })

  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/prices/claude-sonnet-4")).toBe(true)
  })
  const call = server.calls.find((row) => row.method === "PUT" && row.url === "/api/admin/gateway/prices/claude-sonnet-4")
  if (!call) throw new Error("no label request")
  const body = JSON.parse(call.body ?? "null") as GatewayModel
  expect(body.name).toBe("Loft Everyday")
  expect(body.cost).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })
  await waitFor(() => expect(within(table).getByText("Loft Everyday")).toBeTruthy())

  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  expect(await screen.findByRole("dialog", { name: "Loft Everyday" })).toBeTruthy()
})

test("Escape cancels an inline edit and leaves the price alone", async () => {
  const server = modelsServer(freshState())
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Input price for claude-sonnet-4, $3" }).click()
  const input = await screen.findByRole("textbox", { name: "Input price for claude-sonnet-4" })
  fireEvent.input(input, { target: { value: "4" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("4"))
  fireEvent.keyDown(input, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Input price for claude-sonnet-4" })).toBeNull())
  expect(within(table).getByText("$3")).toBeTruthy()
  expect(server.calls.some((call) => call.method === "PUT")).toBe(false)
})

test("a failed price save restores the old value and says so once", async () => {
  const server = modelsServer(freshState(), (request) => {
    if (request.url === "/api/admin/gateway/prices/claude-sonnet-4" && request.method === "PUT") {
      return { status: 500, body: { error: "save failed" } }
    }
    return undefined
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Input price for claude-sonnet-4, $3" }).click()
  const input = await screen.findByRole("textbox", { name: "Input price for claude-sonnet-4" })
  fireEvent.input(input, { target: { value: "4" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("4"))
  fireEvent.keyDown(input, { key: "Enter" })
  expect(await screen.findByText("Couldn't save the price.")).toBeTruthy()
  expect(screen.getAllByText("Couldn't save the price.").length).toBe(1)
  expect(within(table).getByText("$3")).toBeTruthy()
  expect(within(table).queryByText("$4")).toBeNull()
})

test("every hosted tool is listed with a price or No price, and the first price saves from its row", async () => {
  const state = freshState()
  state.tools = { web_search: 0.01 }
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  const defaults = screen.getByRole("region", { name: "Defaults" })
  expect(gatewayHostedTools.map((entry) => entry.tool)).toEqual([
    "web_search",
    "web_fetch",
    "code_execution",
    "file_search",
    "remote_mcp",
  ])
  for (const entry of gatewayHostedTools) {
    expect(within(defaults).getByText(entry.label)).toBeTruthy()
  }
  expect(within(defaults).getAllByText("No price").length).toBe(gatewayHostedTools.length - 1)
  expect(within(defaults).getByText("$0.01")).toBeTruthy()

  within(defaults).getByRole("button", { name: "Price of Web fetch, No price" }).click()
  const price = await within(defaults).findByRole("textbox", { name: "Price of Web fetch" })
  fireEvent.input(price, { target: { value: "0.02" } })
  await waitFor(() => expect((price as HTMLInputElement).value).toBe("0.02"))
  fireEvent.keyDown(price, { key: "Enter" })
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/hosted-tools/web_fetch")).toBe(true)
  })
  await waitFor(() => expect(within(defaults).getByText("$0.02")).toBeTruthy())
  expect(within(defaults).getAllByText("No price").length).toBe(gatewayHostedTools.length - 2)
})

test("an unpriced model requires explicit input, output and cache rates before it can be entitled", async () => {
  const state = freshState()
  state.models = [gatewayModel({ cost: undefined })]
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  within(table).getByRole("button", { name: "Set price for claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  expect(within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).getAttribute("aria-checked")).toBe("false")
  const save = within(sheet).getByRole("button", { name: "Save price" }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  const input = within(sheet).getByRole("textbox", { name: "Input rate" })
  fireEvent.input(input, { target: { value: "0.075" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("0.075"))
  expect(save.disabled).toBe(true)
  expect(server.calls.some((call) => call.method === "PUT")).toBe(false)
  for (const [name, value] of [["Output rate", "1.25"], ["Cache read rate", "0.005"], ["Cache write rate", "0"]] as const) {
    fireEvent.input(within(sheet).getByRole("textbox", { name }), { target: { value } })
  }
  await waitFor(() => expect(save.disabled).toBe(false))
  save.click()
  await waitFor(() => expect(state.models[0]?.cost).toEqual({ input: 0.075, output: 1.25, cacheRead: 0.005, cacheWrite: 0 }))
  expect(await within(sheet).findByRole("button", { name: "Base cache read rate, $0.005" })).toBeTruthy()
})

test("editing a tier cache rate preserves the base rates and other tiers", async () => {
  const state = freshState()
  const cost = {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    tiers: [
      { inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
      { inputTokensAbove: 200_000, input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    ],
  }
  state.models = [gatewayModel({ cost })]
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  const label = "Above 100,000 prompt tokens cache read rate"
  within(sheet).getByRole("button", { name: `${label}, $0.05` }).click()
  const input = await within(sheet).findByRole("textbox", { name: label })
  fireEvent.input(input, { target: { value: "0.045" } })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("0.045"))
  fireEvent.keyDown(input, { key: "Enter" })
  await waitFor(() => expect(state.models[0]?.cost).toEqual({ ...cost, tiers: cost.tiers.map((tier) => tier.inputTokensAbove === 100_000 ? { ...tier, cacheRead: 0.045 } : tier) }))
  expect(await within(sheet).findByRole("button", { name: `${label}, $0.045` })).toBeTruthy()
})

test("a priced hosted tool has default and existing-tenant entitlement controls", async () => {
  const state = freshState()
  state.defaults.allowedHostedTools = []
  state.keys = [gatewayKey({ allowedHostedTools: [] })]
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Manage Web search permissions" }).click()
  const sheet = await screen.findByRole("dialog", { name: "Web search" })
  within(sheet).getByRole("checkbox", { name: "Allow Web search by default" }).click()
  within(sheet).getByRole("checkbox", { name: "acme may use Web search" }).click()
  await waitFor(() => expect(state.defaults.allowedHostedTools).toEqual(["web_search"]))
  await waitFor(() => expect(state.keys[0]?.allowedHostedTools).toEqual(["web_search"]))
  await waitFor(() => expect(within(sheet).getByRole("checkbox", { name: "acme may use Web search" }).getAttribute("aria-checked")).toBe("true"))
})

test("the defaults section saves the budget and a hosted tool price", async () => {
  const state = freshState()
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  const defaults = screen.getByRole("region", { name: "Defaults" })
  expect(within(defaults).getByText("Web search")).toBeTruthy()
  expect(within(defaults).getByText("$0.01")).toBeTruthy()
  expect(within(defaults).getAllByText("No price").length).toBe(4)

  within(defaults).getByRole("button", { name: "Default budget, $10" }).click()
  const budget = await within(defaults).findByRole("textbox", { name: "Default budget" })
  fireEvent.input(budget, { target: { value: "25" } })
  await waitFor(() => expect((budget as HTMLInputElement).value).toBe("25"))
  fireEvent.keyDown(budget, { key: "Enter" })
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/defaults")).toBe(true)
  })
  const saved = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/gateway/defaults")
  if (!saved) throw new Error("no defaults request")
  expect(JSON.parse(saved.body ?? "null")).toEqual({
    models: ["claude-sonnet-4"],
    budgetUsd: 25,
    budgetReset: "monthly",
    rpm: 60,
  })
  await waitFor(() => expect(within(defaults).getByRole("button", { name: "Default budget, $25" })).toBeTruthy())

  within(defaults).getByRole("button", { name: "Price of Web fetch, No price" }).click()
  const fetchPrice = await within(defaults).findByRole("textbox", { name: "Price of Web fetch" })
  fireEvent.input(fetchPrice, { target: { value: "0.02" } })
  await waitFor(() => expect((fetchPrice as HTMLInputElement).value).toBe("0.02"))
  fireEvent.keyDown(fetchPrice, { key: "Enter" })
  await waitFor(() => {
    expect(
      server.calls.some((call) => call.method === "PUT" && call.url === "/api/admin/gateway/hosted-tools/web_fetch"),
    ).toBe(true)
  })
  const tool = server.calls.find((call) => call.method === "PUT" && call.url === "/api/admin/gateway/hosted-tools/web_fetch")
  if (!tool) throw new Error("no hosted tool request")
  expect(JSON.parse(tool.body ?? "null")).toEqual({ priceUsd: 0.02 })
  await waitFor(() => expect(within(defaults).getByText("$0.02")).toBeTruthy())
})

test("a tenant entitlement change patches the key", async () => {
  const state = freshState()
  const server = modelsServer(state)
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  const checkbox = within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" })
  expect(checkbox.getAttribute("aria-checked")).toBe("false")
  checkbox.click()
  await waitFor(() => {
    expect(
      server.calls.some((call) => call.method === "PATCH" && call.url === "/api/admin/gateway/keys/acme"),
    ).toBe(true)
  })
  const patch = server.calls.find((call) => call.method === "PATCH" && call.url === "/api/admin/gateway/keys/acme")
  if (!patch) throw new Error("no key patch")
  expect(JSON.parse(patch.body ?? "null")).toEqual({ allowedModels: ["claude-sonnet-4"] })
  await waitFor(() =>
    expect(within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).getAttribute("aria-checked")).toBe("true"),
  )
})

test("a failed entitlement change leaves the tenant off and says so once", async () => {
  const server = modelsServer(freshState(), (request) => {
    if (request.url === "/api/admin/gateway/keys/acme" && request.method === "PATCH") {
      return { status: 500, body: { error: "patch failed" } }
    }
    return undefined
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  screen.getByRole("button", { name: "Open claude-sonnet-4" }).click()
  const sheet = await screen.findByRole("dialog", { name: "claude-sonnet-4" })
  const checkbox = within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" })
  checkbox.click()
  expect(await within(sheet).findByText("Couldn't change the models for acme.")).toBeTruthy()
  expect(within(sheet).getAllByText("Couldn't change the models for acme.").length).toBe(1)
  expect(within(sheet).getByRole("checkbox", { name: "acme may use claude-sonnet-4" }).getAttribute("aria-checked")).toBe("false")
})

test("removing a model price asks first and drops a row the override alone created", async () => {
  const state = freshState()
  state.models = [
    gatewayModel(),
    gatewayModel({
      id: "gpt-4o",
      provider: "OpenAI",
      api: "openai-completions",
      baseUrl: "https://api.openai.com/v1",
    }),
  ]
  const server = modelsServer(state, (request) => {
    if (request.url === "/api/admin/gateway/prices/claude-sonnet-4" && request.method === "DELETE") {
      state.models = state.models.filter((model) => model.id !== "claude-sonnet-4")
      return { status: 204 }
    }
    return undefined
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  expect(within(table).getByRole("button", { name: "Remove the price for claude-sonnet-4" })).toBeTruthy()
  const removes = () => server.calls.filter((call) => call.method === "DELETE").length

  screen.getByRole("button", { name: "Remove the price for claude-sonnet-4" }).click()
  expect(await screen.findByText("Remove the price for claude-sonnet-4?")).toBeTruthy()
  expect(removes()).toBe(0)
  screen.getByRole("button", { name: "Keep" }).click()
  await waitFor(() => expect(screen.queryByText("Remove the price for claude-sonnet-4?")).toBeNull())
  expect(removes()).toBe(0)

  screen.getByRole("button", { name: "Remove the price for claude-sonnet-4" }).click()
  expect(await screen.findByText("Remove the price for claude-sonnet-4?")).toBeTruthy()
  screen.getByRole("button", { name: "Remove" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/gateway/prices/claude-sonnet-4")).toBe(true)
  })
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open claude-sonnet-4" })).toBeNull())
  expect(screen.getByRole("button", { name: "Open gpt-4o" })).toBeTruthy()
  expect(server.calls.filter((call) => call.method === "GET" && call.url === "/api/admin/gateway/models").length).toBeGreaterThan(1)
})

test("a model with a built-in price keeps its row at the price the gateway reports", async () => {
  const state = freshState()
  state.models = [gatewayModel({ cost: { input: 5, output: 20, cacheRead: 0.5, cacheWrite: 5 } })]
  const server = modelsServer(state, (request) => {
    if (request.url === "/api/admin/gateway/prices/claude-sonnet-4" && request.method === "DELETE") {
      state.models = [gatewayModel({ cost: { input: 2.5, output: 10, cacheRead: 0.25, cacheWrite: 2.5 } })]
      return { status: 204 }
    }
    return undefined
  })
  render(() => <App api={server.api} />)
  const table = await screen.findByRole("table", { name: "Models" })
  expect(within(table).getByText("$5")).toBeTruthy()

  screen.getByRole("button", { name: "Remove the price for claude-sonnet-4" }).click()
  expect(await screen.findByText("Remove the price for claude-sonnet-4?")).toBeTruthy()
  screen.getByRole("button", { name: "Remove" }).click()
  await waitFor(() => {
    expect(server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/gateway/prices/claude-sonnet-4")).toBe(true)
  })
  await waitFor(() => expect(within(table).getByText("$2.5")).toBeTruthy())
  expect(await within(table).findByRole("button", { name: "Remove the price for claude-sonnet-4" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Open claude-sonnet-4" })).toBeTruthy()
  expect(screen.queryByText("Remove the price for claude-sonnet-4?")).toBeNull()
})

test("removing a hosted tool price asks first and leaves the tool with No price", async () => {
  const state = freshState()
  const server = modelsServer(state, (request) => {
    if (request.url === "/api/admin/gateway/hosted-tools/web_search" && request.method === "DELETE") {
      state.tools = {}
      return { status: 204 }
    }
    return undefined
  })
  render(() => <App api={server.api} />)
  await screen.findByRole("table", { name: "Models" })
  const defaults = screen.getByRole("region", { name: "Defaults" })
  expect(within(defaults).getByText("$0.01")).toBeTruthy()
  expect(within(defaults).getAllByText("No price").length).toBe(4)
  const removes = () => server.calls.filter((call) => call.method === "DELETE").length

  screen.getByRole("button", { name: "Remove the price for Web search" }).click()
  expect(await screen.findByText("Remove the price for Web search?")).toBeTruthy()
  expect(removes()).toBe(0)
  screen.getByRole("button", { name: "Keep" }).click()
  await waitFor(() => expect(screen.queryByText("Remove the price for Web search?")).toBeNull())
  expect(removes()).toBe(0)

  screen.getByRole("button", { name: "Remove the price for Web search" }).click()
  expect(await screen.findByText("Remove the price for Web search?")).toBeTruthy()
  screen.getByRole("button", { name: "Remove" }).click()
  await waitFor(() => {
    expect(
      server.calls.some((call) => call.method === "DELETE" && call.url === "/api/admin/gateway/hosted-tools/web_search"),
    ).toBe(true)
  })
  await waitFor(() => expect(within(defaults).getAllByText("No price").length).toBe(5))
  expect(within(defaults).getByText("Web search")).toBeTruthy()
  expect(within(defaults).queryByText("$0.01")).toBeNull()
  expect(server.calls.filter((call) => call.method === "GET" && call.url === "/api/admin/gateway/hosted-tools").length).toBeGreaterThan(1)
})
