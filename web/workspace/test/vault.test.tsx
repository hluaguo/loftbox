import type { AcpChannel, AgentInfo, ClientMessage, Loftd, ServerMessage } from "@loftbox/shared/api"
import { createMemoryVaultKeys } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createRoot, flush } from "solid-js"
import { expect, test, vi } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createWorkspace } from "../src/state/workspace.ts"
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
  authMethods: [{ id: "subscription-login", name: "Claude Subscription", type: "terminal", args: ["--cli", "auth", "login", "--claudeai"] }],
}

const vaultMessages = (sent: ClientMessage[]) => sent.filter((m) => m.type.startsWith("vault."))

test("an absent vault is created once with a key this browser keeps", async () => {
  const { api, sent, emit } = channel()
  const keys = createMemoryVaultKeys()
  const { stop } = createRoot((dispose) => ({ workspace: createWorkspace(api, keys), stop: dispose }))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "absent" }] })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "absent" }] })
  await vi.waitFor(() => expect(vaultMessages(sent)).toHaveLength(1))
  const stored = await keys.get("v-claude")
  expect(stored).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(sent).toContainEqual({ type: "vault.create", agent: "claude", key: stored })
  stop()
})

test("a locked vault unlocks with the stored key, and a wrong key marks it lost", async () => {
  const { api, sent, emit } = channel()
  const keys = createMemoryVaultKeys()
  const key = await keys.claim("v-claude")
  const { workspace, stop } = createRoot((dispose) => ({ workspace: createWorkspace(api, keys), stop: dispose }))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await vi.waitFor(() => expect(sent).toContainEqual({ type: "vault.unlock", agent: "claude", key }))

  emit({ type: "vault", agent: "claude", ok: false, code: "wrong-key", message: "the key does not open this vault" })
  flush()
  expect(workspace.state.vaults["claude"]).toEqual({ busy: false, lost: true })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await Promise.resolve()
  expect(vaultMessages(sent)).toHaveLength(1)
  stop()
})

test("a browser without the key offers to sign in again, which resets the vault", async () => {
  const { api, sent, emit } = channel()
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions: api }
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }))
  const card = await screen.findByRole("region", { name: "Sign in to Claude Code" })
  expect(card.textContent).toContain("This browser doesn't have your Claude Code sign-in")
  expect(screen.queryByRole("button", { name: "Claude Subscription" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Sign in again" }))
  fireEvent.click(await screen.findByRole("button", { name: "Reset and sign in" }))
  await waitFor(() => expect(vaultMessages(sent).map((m) => m.type)).toEqual(["vault.reset"]))
  await waitFor(() => expect(screen.getAllByText("Signing in…").length).toBeGreaterThan(0))

  emit({ type: "vault", agent: "claude", ok: true })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "open", needsSignIn: true }] })
  expect(await screen.findByRole("button", { name: "Claude Subscription" })).toBeTruthy()
})

test("a create that lost the race unlocks from the fresh agents frame", async () => {
  const { api, sent, emit } = channel()
  const keys = createMemoryVaultKeys()
  const { workspace, stop } = createRoot((dispose) => ({ workspace: createWorkspace(api, keys), stop: dispose }))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "absent" }] })
  await vi.waitFor(() => expect(vaultMessages(sent).map((m) => m.type)).toEqual(["vault.create"]))
  const key = await keys.get("v-claude")
  expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)

  emit({ type: "vault", agent: "claude", ok: false, code: "exists", message: "vault already exists" })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await vi.waitFor(() => expect(vaultMessages(sent).map((m) => m.type)).toEqual(["vault.create", "vault.unlock"]))
  expect(vaultMessages(sent).at(-1)).toEqual({ type: "vault.unlock", agent: "claude", key })

  emit({ type: "vault", agent: "claude", ok: false, code: "wrong-key", message: "the key does not open this vault" })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await vi.waitFor(() => expect(workspace.state.vaults["claude"]).toEqual({ busy: false, lost: true }))
  expect(vaultMessages(sent)).toHaveLength(2)
  stop()
})

test("a repeated locked frame unlocks once with the stored key", async () => {
  const { api, sent, emit } = channel()
  const keys = createMemoryVaultKeys()
  const key = await keys.claim("v-claude")
  const { workspace, stop } = createRoot((dispose) => ({ workspace: createWorkspace(api, keys), stop: dispose }))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await vi.waitFor(() => expect(vaultMessages(sent)).toHaveLength(1))

  emit({ type: "vault", agent: "claude", ok: false, code: "exists", message: "vault already exists" })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await Promise.resolve()
  await Promise.resolve()
  expect(vaultMessages(sent)).toEqual([{ type: "vault.unlock", agent: "claude", key }])
  expect(workspace.state.vaults["claude"]).toEqual({ busy: false, lost: false })
  stop()
})

test("a locked vault without a stored key ends on the sign-in card", async () => {
  const { api, sent, emit } = channel()
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions: api }
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }))
  await screen.findByRole("button", { name: "Sign in again" })

  emit({ type: "vault", agent: "claude", ok: false, code: "exists", message: "vault already exists" })
  emit({ type: "agents", defaultAgent: "claude", agents: [{ ...claude, vault: "locked" }] })
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy())
  expect(vaultMessages(sent)).toEqual([])
  expect(screen.queryByRole("button", { name: "Claude Subscription" })).toBeNull()
})
