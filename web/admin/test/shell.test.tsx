import { render, screen, within } from "@solidjs/testing-library"
import { beforeEach, expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { agentsView, agent, createServer } from "./fixtures.ts"

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/tenants")
})

function shellServer() {
  return createServer((request) => {
    if (request.url === "/api/me") {
      return { body: { tenant: "acme", email: "admin@corp.test", name: "acme", role: "admin" } }
    }
    if (request.url === "/api/admin/agents") return { body: agentsView([agent()]) }
    if (request.url === "/api/admin/tenants" && request.method === "GET") return { body: [] }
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

test("the rail has five rows, only Tenants and Agents have a route, and the rest are disabled", async () => {
  const server = shellServer()
  render(() => <App api={server.api} />)
  const nav = screen.getByRole("navigation", { name: "Admin" })
  expect([...nav.querySelectorAll("a, button")].map((row) => row.textContent)).toEqual([
    "Tenants",
    "Agents",
    "Models & budgets",
    "Egress",
    "Activity",
  ])
  const tenants = within(nav).getByRole("link", { name: "Tenants" })
  expect(tenants.getAttribute("href")).toBe("/admin/tenants")
  expect(tenants.getAttribute("aria-current")).toBe("page")
  expect(within(nav).getByRole("link", { name: "Agents" }).getAttribute("href")).toBe("/admin/agents")
  for (const label of ["Models & budgets", "Egress", "Activity"]) {
    const row = within(nav).getByRole("button", { name: label })
    expect((row as HTMLButtonElement).disabled).toBe(true)
    expect(row.getAttribute("href")).toBeNull()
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
