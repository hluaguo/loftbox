import { test, expect, openWorkspace } from "./fixtures.ts"
import { sidebar } from "./workspace-helpers.ts"

test("Codex subscription card stays usable across account refreshes and disconnect", async ({ page, fixture }) => {
  let connected = true
  let used = 35
  const actions: string[] = []
  await page.routeWebSocket(/\/acp\/ws$/, (socket) => {
    const server = socket.connectToServer()
    let latest: Record<string, unknown> = { type: "agents", agents: [] }
    const publish = () => {
      const agents = Array.isArray(latest["agents"]) ? latest["agents"] : []
      socket.send(JSON.stringify({
        ...latest,
        agents: [...agents, {
          name: "codex", label: "Codex", signIn: "user", ready: true, connected: true,
          needsSignIn: !connected, accountManagement: true,
          authMethods: [{ id: "chat-gpt-device-code", name: "Continue with ChatGPT" }],
          providerAccount: connected ? {
            state: "signed-in", provider: "chatgpt", email: "subscriber@example.test", plan: "plus",
            usage: {
              checkedAt: "2026-11-30T01:00:00Z",
              windows: [
                { id: "primary", usedPercent: used, windowMinutes: 300, resetsAt: "2026-11-30T05:00:00Z" },
                { id: "secondary", usedPercent: 85, windowMinutes: 10080, resetsAt: "2026-12-07T01:00:00Z" },
              ],
            },
          } : { state: "signed-out", provider: "chatgpt" },
        }],
      }))
    }
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Record<string, unknown>
      if (frame["type"] === "agents") {
        latest = frame
        publish()
      } else socket.send(message)
    })
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Record<string, unknown>
      const type = frame["type"]
      if (frame["agent"] === "codex" && (type === "account.refresh" || type === "account.logout")) {
        actions.push(type)
        if (type === "account.refresh") used += 1
        else connected = false
        publish()
        socket.send(JSON.stringify({ type: "account.result", agent: "codex", operation: type, ok: true }))
      } else server.send(message)
    })
  })

  await openWorkspace(page, fixture)
  await sidebar(page).getByRole("button", { name: "Settings" }).click()
  const card = page.getByRole("region", { name: "Sign in to Codex" })
  await expect(card.getByText("subscriber@example.test")).toBeVisible()
  await expect(card.getByText("ChatGPT Plus")).toBeVisible()
  const usage = card.getByRole("meter", { name: "Codex 5-hour limit" })
  await expect(usage).toBeVisible()
  const before = await usage.getAttribute("aria-valuenow")
  await card.getByRole("button", { name: "Refresh usage" }).click()
  await expect(usage).not.toHaveAttribute("aria-valuenow", before ?? "")
  const secondary = card.getByRole("meter", { name: "Codex weekly limit" })
  await expect(secondary).toHaveAttribute("aria-valuenow", "85")
  await expect(card.getByRole("link", { name: "Manage subscription" })).toHaveAttribute("href", "https://chatgpt.com/#settings/Usage")
  await page.setViewportSize({ width: 850, height: 700 })
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(card.getByRole("button", { name: "Disconnect" })).toBeVisible()
  await card.getByRole("button", { name: "Disconnect" }).click()
  await expect(card.getByRole("button", { name: "Cancel" })).toBeFocused()
  expect(actions).not.toContain("account.logout")
  await page.keyboard.press("Escape")
  await expect(card.getByRole("button", { name: "Disconnect" })).toBeFocused()
  await card.getByRole("button", { name: "Disconnect" }).click()
  await card.getByRole("button", { name: "Disconnect account" }).click()
  await expect(card.getByRole("button", { name: "Continue with ChatGPT" })).toBeVisible()
  await expect(card.getByRole("meter")).toHaveCount(0)
  expect(actions).toContain("account.logout")
})
