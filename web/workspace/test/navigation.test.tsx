import type { AcpChannel, AgentInfo, ClientMessage, Loftd, ServerMessage } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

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

const loft: AgentInfo = { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true }

const codex: AgentInfo = {
  name: "codex",
  label: "Codex",
  default: false,
  signIn: "user",
  ready: true,
  connected: true,
  needsSignIn: true,
  vault: "open",
  vaultId: "v-codex",
  authMethods: [
    { id: "chat-gpt", name: "ChatGPT" },
    { id: "chat-gpt-device-code", name: "ChatGPT (device code)" },
  ],
}

function renderWith(api: AcpChannel) {
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions: api }
  return render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
}

test("the footer opens Settings with one row per user agent, its state and methods, and not the gateway agents", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "loft", agents: [loft, codex] })

  const settingsButton = await screen.findByRole("button", { name: "Settings" })
  settingsButton.click()
  const heading = await screen.findByRole("heading", { name: "Settings" })
  await waitFor(() => expect(document.activeElement).toBe(heading))

  const accounts = await screen.findByRole("region", { name: "Agent accounts" })
  expect(within(accounts).getByText("Gateway agents use your workspace's key instead, so they aren't listed here.")).toBeTruthy()
  expect(within(accounts).queryByText("Loft")).toBeNull()
  const card = within(accounts).getByRole("region", { name: "Sign in to Codex" })
  expect(within(card).getByText("Codex")).toBeTruthy()
  expect(within(card).getByText("Not signed in")).toBeTruthy()
  expect(within(card).getByText(/uses your own account/)).toBeTruthy()

  within(card).getByRole("button", { name: "ChatGPT (device code)" }).click()
  expect(sent).toContainEqual({ type: "authenticate", agent: "codex", methodId: "chat-gpt-device-code" })

  fireEvent.keyDown(document, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(settingsButton))
})

test("a task that needs sign-in shows one line, and its Sign in action opens Settings with the agent in view", async () => {
  const { api, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [{ ...codex, default: true }] })

  expect(await screen.findByText("Sign in to Codex to continue")).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Sign in to Codex" })).toBeNull()
  const signIn = screen.getByRole("button", { name: "Sign in" })
  signIn.click()
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy()
  const card = await screen.findByRole("region", { name: "Sign in to Codex" })
  expect(within(card).getByText("Not signed in")).toBeTruthy()
  expect(within(card).getByRole("button", { name: "ChatGPT (device code)" })).toBeTruthy()
})

test("the compact drawer carries the footer settings button", async () => {
  setViewportWidth(500)
  renderWith(createTestLoftd({ delayScale: 0 }).sessions)
  window.dispatchEvent(new Event("resize"))
  await screen.findByRole("heading", { name: "What should we work on?" })

  ;(await screen.findByRole("button", { name: "Show tasks" })).click()
  const drawer = await screen.findByRole("navigation", { name: "Tasks" })
  within(drawer).getByRole("button", { name: "Settings" }).click()
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy()
  expect(screen.queryByRole("navigation", { name: "Tasks" })).toBeNull()
})
