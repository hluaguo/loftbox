import type { AcpChannel, AgentInfo, ClientMessage, Loftd, ServerMessage } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function channel() {
  const sent: ClientMessage[] = []
  const listeners = new Set<(message: ServerMessage) => void>()
  const api: AcpChannel = {
    send: (message) => {
      sent.push(message)
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => undefined,
  }
  const emit = (message: ServerMessage) => {
    for (const listener of listeners) listener(message)
  }
  return { api, sent, emit }
}

const claude: AgentInfo = {
  name: "claude",
  label: "Claude Code",
  default: true,
  signIn: "user",
  ready: true,
  connected: false,
  vaultId: "v-claude",
  authMethods: [{ id: "claude-ai-login", name: "Claude Subscription", type: "terminal", args: ["--cli", "auth", "login", "--claudeai"] }],
}

const vaultMessages = (sent: ClientMessage[]) => sent.filter((message) => message.type.startsWith("vault."))

async function showLostVault() {
  const { api, sent, emit } = channel()
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions: api }
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }))
  await screen.findByRole("region", { name: "Sign in to Claude Code" })
  return { sent, emit }
}

test("signing in again explains the reset before sending anything", async () => {
  const { sent } = await showLostVault()
  await screen.findByRole("button", { name: "Sign in again" })

  fireEvent.click(screen.getByRole("button", { name: "Sign in again" }))

  expect(vaultMessages(sent)).toEqual([])
  const confirm = await screen.findByRole("button", { name: "Reset and sign in" })
  expect(document.activeElement).toBe(confirm)
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy()
  expect(screen.getByRole("region", { name: "Sign in to Claude Code" }).textContent).toContain(
    "This browser gets a new key, Claude Code signs in again from scratch, its local conversation history is deleted, and other browsers are signed out.",
  )
  expect(vaultMessages(sent)).toEqual([])
})

test("confirming the reset sends one vault.reset with a new vault key and shows the spinner", async () => {
  const { sent } = await showLostVault()
  fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }))
  fireEvent.click(await screen.findByRole("button", { name: "Reset and sign in" }))

  await waitFor(() => expect(vaultMessages(sent)).toHaveLength(1))
  expect(vaultMessages(sent)[0]).toMatchObject({ type: "vault.reset", agent: "claude" })
  expect(vaultMessages(sent)[0]).toHaveProperty("key", expect.stringMatching(/^[A-Za-z0-9_-]{43}$/))
  await waitFor(() => expect(screen.getAllByText("Signing in…").length).toBeGreaterThan(0))
  expect(screen.queryByRole("button", { name: "Reset and sign in" })).toBeNull()
  expect(vaultMessages(sent)).toHaveLength(1)
})

test("cancelling with the button or Escape sends nothing and restores Sign in again", async () => {
  const { sent } = await showLostVault()
  fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }))
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

  expect(vaultMessages(sent)).toEqual([])
  expect(await screen.findByRole("button", { name: "Sign in again" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Reset and sign in" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Sign in again" }))
  await screen.findByRole("button", { name: "Reset and sign in" })
  fireEvent.keyDown(document, { key: "Escape" })

  expect(vaultMessages(sent)).toEqual([])
  expect(await screen.findByRole("button", { name: "Sign in again" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Reset and sign in" })).toBeNull()
})
