import { render, screen, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agentsView, agent, createServer } from "./fixtures.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/tenants")
})

function nav(): HTMLElement {
  return screen.getByRole("navigation", { name: "Admin" })
}

function shellServer() {
  return createServer((request) => {
    if (request.url === "/api/me") {
      return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    }
    if (request.url === "/api/admin/agents") return { body: agentsView([agent()]) }
    if (request.url === "/api/admin/tenants" && request.method === "GET") return { body: [] }
    if (request.url === "/api/admin/gateway/models") return { body: [] }
    if (request.url === "/api/admin/gateway/defaults") {
      return { body: { models: [], budgetUsd: 10, budgetReset: "monthly", rpm: 60 } }
    }
    if (request.url === "/api/admin/gateway/hosted-tools") return { body: {} }
    if (request.url === "/api/admin/gateway/keys") return { body: [] }
    if (request.url === "/api/admin/gateway/egress") {
      return { body: { mode: "denylist", rules: [], providerHosts: [] } }
    }
    if (request.url === "/api/admin/gateway/requests") return { body: [] }
    if (request.url === "/api/admin/egress-audit") return { body: [] }
    if (request.url === "/api/admin/events") return { body: [] }
    return { status: 404, body: { error: "not found" } }
  })
}

test("a first load shows a quiet skeleton before the empty tenant list", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  expect(screen.getByRole("status").textContent).toBe("Loading tenants…")
  expect(screen.queryByRole("table")).toBeNull()
  expect(await screen.findByText("No tenants have signed in yet.")).toBeTruthy()
  expect(screen.queryByRole("table")).toBeNull()
})

test("the rail has six rows and every row has a route", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  const rail = nav()
  expect([...rail.querySelectorAll("a, button")].map((row) => row.textContent)).toEqual([
    "Tenants",
    "Agents",
    "Sessions",
    "Models & budgets",
    "Egress",
    "Activity",
  ])
  const tenants = within(rail).getByRole("link", { name: "Tenants" })
  expect(tenants.getAttribute("href")).toBe("/admin/tenants")
  expect(tenants.getAttribute("aria-current")).toBe("page")
  expect(within(rail).getByRole("link", { name: "Agents" }).getAttribute("href")).toBe("/admin/agents")
  expect(within(rail).getByRole("link", { name: "Sessions" }).getAttribute("href")).toBe("/admin/sessions")
  expect(within(rail).getByRole("link", { name: "Models & budgets" }).getAttribute("href")).toBe("/admin/models")
  expect(within(rail).getByRole("link", { name: "Egress" }).getAttribute("href")).toBe("/admin/egress")
  expect(within(rail).getByRole("link", { name: "Activity" }).getAttribute("href")).toBe("/admin/activity")
  expect(rail.querySelectorAll("button").length).toBe(0)
})

test("the footer opens the workspace and signs out", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  await screen.findByRole("heading", { level: 1 })
  const open = screen.getByText("Open workspace").closest("a")
  if (!open) throw new Error("Open workspace is not a link")
  expect(open.getAttribute("href")).toBe(`${window.location.origin}/`)
  const signOut = screen.getByRole("button", { name: "Sign out" }).closest("form")
  expect(signOut?.getAttribute("method")).toBe("post")
  expect(signOut?.getAttribute("action")).toBe("/logout")
})

test("each additional rail row routes", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  const pages = [
    { label: "Sessions", path: "/admin/sessions" },
    { label: "Models & budgets", path: "/admin/models" },
    { label: "Egress", path: "/admin/egress" },
    { label: "Activity", path: "/admin/activity" },
  ]
  for (const page of pages) {
    within(nav()).getByRole("link", { name: page.label }).click()
    expect(await screen.findByRole("heading", { level: 1, name: page.label })).toBeTruthy()
    expect(window.location.pathname).toBe(page.path)
    expect(within(nav()).getByRole("link", { name: page.label }).getAttribute("aria-current")).toBe("page")
  }
})

test("the footer shows the admin email and signs out with a form post", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  expect(await screen.findByText("admin@corp.test")).toBeTruthy()
  const form = screen.getByRole("button", { name: "Sign out" }).closest("form")
  if (!(form instanceof HTMLFormElement)) throw new Error("Sign out is not inside a form")
  expect(form.getAttribute("method")).toBe("post")
  expect(form.getAttribute("action")).toBe("/logout")
})

test("choosing Agents swaps the page without leaving the shell", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  within(screen.getByRole("navigation", { name: "Admin" })).getByRole("link", { name: "Agents" }).click()
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeTruthy()
  expect(window.location.pathname).toBe("/admin/agents")
  expect(screen.getByRole("link", { name: "Agents" }).getAttribute("aria-current")).toBe("page")
  expect(await screen.findByRole("table", { name: "Agents" })).toBeTruthy()
  expect(screen.getByText("Loft")).toBeTruthy()
})

test("each admin page has exactly one heading, which names the page", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  await screen.findByText("No tenants have signed in yet.")
  const headings = screen.getAllByRole("heading")
  expect(headings.map((heading) => heading.tagName)).toEqual(["H1"])
  expect(headings[0]?.textContent).toBe("Tenants")
})

test("the rail rows ease their hover fill instead of snapping", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  await screen.findByText("No tenants have signed in yet.")
  const row = within(nav()).getByRole("link", { name: "Models & budgets" })
  const rowClasses = (row.getAttribute("class") ?? "").split(/\s+/)
  expect(rowClasses).toContain("transition-colors")
  expect(rowClasses).toContain("motion-reduce:transition-none")
})
