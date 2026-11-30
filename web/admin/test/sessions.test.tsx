import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { createAgent } from "@ui-sdk/solid/agent"
import { expect, test, vi } from "vitest"
import { SessionsPage } from "../src/pages/sessions.tsx"
import type { AgentSession, AgentSessionsView, SessionBackup } from "../src/http.ts"
import { createServer, tenant } from "./fixtures.ts"

const task: AgentSession = { id: "task-1", agent: "codex", created: "2026-11-01T00:00:00Z", updated: "2026-11-02T00:00:00Z", busy: true, awaitingApproval: true, history: "captured" }
const saved: SessionBackup = {
  id: "backup-1",
  storedAt: "2026-11-03T00:00:00Z",
  bytes: 1200,
  manifest: { version: 1, tenant: "acme", capturedAt: "2026-11-03T00:00:00Z", agents: [{ agent: "codex", state: "listed" }, { agent: "claude", state: "locked" }], sessions: [{ ...task, bytes: 50, sha256: "digest" }] },
}

const bridge = createAgent()

test("admins can inspect the active session, confirm a stop, and create and download a backup", async () => {
  let current: AgentSessionsView = { vm: { state: "running" }, inventory: { sessions: [task], agents: [{ agent: "codex", state: "listed" }] }, backups: [] }
  const server = createServer((request) => {
    if (request.url === "/api/admin/tenants") return { body: [tenant()] }
    if (request.url === "/api/admin/agent-sessions/acme") return { body: current }
    if (request.url.endsWith("/cancel")) {
      current = { ...current, inventory: { sessions: [{ ...task, busy: false, awaitingApproval: false }], agents: [{ agent: "codex", state: "listed" }] } }
      return { status: 204 }
    }
    if (request.url.endsWith("/backup")) {
      current = { ...current, backups: [saved] }
      return { body: saved }
    }
    if (request.url.endsWith("/download")) return { body: { url: "https://ws.loft.test/_loftbox/session-backup?code=temporary" } }
    return { status: 404 }
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click")
  try {
    render(() => <SessionsPage api={server.api} />)
    const tasks = await screen.findByRole("table", { name: "Agent sessions" })
    expect(within(tasks).getByText("Needs approval")).toBeTruthy()
    const names = bridge.snapshot().filter((entry) => !entry.offPage && entry.component !== "more").map((entry) => entry.label)
    expect(names).toEqual(expect.arrayContaining(["Tenant", "Refresh", "Create backup", "Stop task task-1"]))
    screen.getByRole("button", { name: "Stop task task-1" }).click()
    const keep = await screen.findByRole("button", { name: "Keep running" })
    keep.click()
    expect(server.calls.some((request) => request.url.endsWith("/cancel"))).toBe(false)
    const stop = await screen.findByRole("button", { name: "Stop task task-1" })
    stop.click()
    const confirm = await screen.findByRole("button", { name: "Confirm stop" })
    confirm.click()
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop task task-1" })).toBeNull())
    expect(server.calls.some((request) => request.method === "POST" && request.url.endsWith("/task-1/cancel"))).toBe(true)
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create backup" }).disabled).toBe(false))
    screen.getByRole("button", { name: "Create backup" }).click()
    const backups = await screen.findByRole("table", { name: "Session backups" })
    expect(within(backups).getByText("1 of 1 captured")).toBeTruthy()
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Download backup backup-1" }).disabled).toBe(false))
    screen.getByRole("button", { name: "Download backup backup-1" }).click()
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
    expect(server.calls.some((request) => request.method === "POST" && request.url.endsWith("/backup/backup-1/download"))).toBe(true)
  } finally {
    click.mockRestore()
  }
})

test("a stopped workspace shows a historic backup and cannot stop a task or request a live backup", async () => {
  const server = createServer((request) => request.url === "/api/admin/tenants"
    ? { body: [tenant({ vm: { state: "stopped" } })] }
    : { body: { vm: { state: "stopped" }, backups: [saved] } })
  render(() => <SessionsPage api={server.api} />)
  expect(await screen.findByRole("heading", { name: "Last saved tasks" })).toBeTruthy()
  expect(screen.getByText("Was waiting")).toBeTruthy()
  expect(screen.getByText("Sign-in locked", { exact: false })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Stop task task-1" })).toBeNull()
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create backup" }).disabled).toBe(true)
  expect(screen.getByRole("button", { name: "Download backup backup-1" })).toBeTruthy()
})
