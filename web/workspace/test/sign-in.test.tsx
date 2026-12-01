import type { AcpChannel, AgentInfo, ClientMessage, Loftd, ServerMessage, TerminalApi } from "@loftbox/shared/api"
import { signInTerminalPath } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { createRoot, flush } from "solid-js"
import { createAgent } from "@ui-sdk/solid/agent"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { createWorkspace } from "../src/state/workspace.ts"
import { LoftdContext } from "../src/loftd-context.ts"
import { deviceCode, plainTerminalText, signInMethods } from "../src/views/sign-in.tsx"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

const ESC = String.fromCharCode(27)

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

const codex: AgentInfo = {
  name: "codex",
  label: "Codex",
  default: true,
  signIn: "user",
  ready: true,
  connected: true,
  needsSignIn: true,
  authMethods: [
    { id: "api-key", name: "API Key", _meta: { "api-key": { provider: "openai" } } },
    { id: "chat-gpt", name: "ChatGPT" },
    { id: "chat-gpt-device-code", name: "ChatGPT (device code)" },
  ],
}

const claude: AgentInfo = {
  name: "claude",
  label: "Claude Code",
  default: true,
  signIn: "user",
  ready: true,
  connected: true,
  needsSignIn: true,
  authMethods: [{ id: "subscription-login", name: "Claude Subscription", type: "terminal", args: ["--cli", "auth", "login", "--claudeai"] }],
}

function renderWith(sessions: AcpChannel, overrides: Partial<Loftd> = {}) {
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions, ...overrides }
  return render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
}

async function openSettings() {
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }))
  await screen.findByRole("heading", { name: "Settings" })
}

test("terminal output loses escape sequences but keeps text and links", () => {
  const raw = `${ESC}[1mOpen${ESC}[0m ${ESC}]8;;https://claude.ai/x${ESC}\\link${ESC}]8;;${ESC}\\ https://claude.ai/oauth?code=1\r\nPaste code: `
  expect(plainTerminalText(raw)).toBe("Open link https://claude.ai/oauth?code=1\nPaste code: ")
})

test("sign-in methods hide gateway and API-key methods and the browser flow next to device code", () => {
  expect(signInMethods(codex).map((m) => m.id)).toEqual(["chat-gpt-device-code"])
  expect(signInMethods(claude).map((m) => m.id)).toEqual(["subscription-login"])
  expect(signInMethods({ ...codex, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }] }).map((m) => m.id)).toEqual(["chat-gpt"])
})

test("the code is read from the provider's device-code message", () => {
  expect(deviceCode("Sign in to ChatGPT and enter this code: ABCD-1234")).toBe("ABCD-1234")
  expect(deviceCode("Enter this code: ABCD-1234.")).toBe("ABCD-1234")
  expect(deviceCode("Sign in to ChatGPT in your browser")).toBeNull()
})

test("device-code sign-in shows numbered steps, the link, the code and two Copy buttons", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  await openSettings()

  fireEvent.click(await screen.findByRole("button", { name: "ChatGPT (device code)" }))
  expect(sent).toContainEqual({ type: "authenticate", agent: "codex", methodId: "chat-gpt-device-code" })
  emit({ type: "elicitation", agent: "codex", requestId: "r1", message: "Sign in to ChatGPT and enter this code: ABCD-1234", url: "https://auth.openai.com/codex/device" })

  const row = screen.getByRole("region", { name: "Sign in to Codex" })
  const steps = await within(row).findByRole("list")
  expect(within(steps).getAllByRole("listitem")).toHaveLength(2)
  expect(screen.getByText("Open this link in your browser")).toBeTruthy()
  expect(screen.getByText("Enter this code")).toBeTruthy()

  const url = within(steps).getByText("https://auth.openai.com/codex/device")
  expect(url.className).toContain("font-mono")
  const code = within(steps).getByText("ABCD-1234")
  expect(code.className).toContain("tabular-nums")
  expect(screen.queryByText(/Sign in to ChatGPT and enter this code/)).toBeNull()

  const copies = within(steps).getAllByRole("button", { name: "Copy" })
  expect(copies).toHaveLength(2)
  const [urlCopy, codeCopy] = copies
  if (!urlCopy || !codeCopy) throw new Error("expected a Copy button for the link and the code")
  fireEvent.click(urlCopy)
  await waitFor(() => expect(urlCopy.textContent).toBe("Copied"))
  expect(await navigator.clipboard.readText()).toBe("https://auth.openai.com/codex/device")
  fireEvent.click(codeCopy)
  await waitFor(() => expect(codeCopy.textContent).toBe("Copied"))
  expect(await navigator.clipboard.readText()).toBe("ABCD-1234")
  expect(urlCopy.textContent).toBe("Copied")
})

test("device-code sign-in opens the URL, answers it, and reports signed in", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  await openSettings()

  fireEvent.click(await screen.findByRole("button", { name: "ChatGPT (device code)" }))
  await waitFor(() => expect(screen.getAllByText("Signing in…").length).toBeGreaterThan(0))

  emit({ type: "elicitation", agent: "codex", requestId: "r1", message: "Sign in to ChatGPT and enter this code: ABCD-1234", url: "https://auth.openai.com/codex/device" })
  await screen.findByText("ABCD-1234")
  const link = screen.getByRole("link", { name: "Open link" })
  expect(link.getAttribute("href")).toBe("https://auth.openai.com/codex/device")
  expect(link.getAttribute("rel")).toBe("noopener noreferrer")
  link.addEventListener("click", (event) => event.preventDefault())
  fireEvent.click(link)
  expect(sent).toContainEqual({ type: "elicitation", requestId: "r1", action: "accept" })
  await screen.findByText(/Finish signing in on auth.openai.com/)

  emit({ type: "elicitation.done", agent: "codex", requestId: "r1" })
  emit({ type: "authenticated", agent: "codex", methodId: "chat-gpt-device-code", ok: true })
  emit({ type: "agents", defaultAgent: "codex", agents: [{ ...codex, needsSignIn: false }] })
  await waitFor(() => expect(screen.getByText("Signed in")).toBeTruthy())
  expect(screen.getByRole("button", { name: "ChatGPT (device code)" })).toBeTruthy()
})

test("a failed sign-in says so and offers the methods again", async () => {
  const { api, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  await openSettings()
  fireEvent.click(await screen.findByRole("button", { name: "ChatGPT (device code)" }))
  emit({ type: "error", agent: "codex", message: "authenticate codex: login timed out" })
  await screen.findByText("authenticate codex: login timed out")
  expect(screen.getByRole("button", { name: "ChatGPT (device code)" })).toBeTruthy()
})

test("a terminal method opens the sign-in terminal with one heading and no second title", async () => {
  const { api, emit } = channel()
  const opened: string[] = []
  const terminal = (agent: string, methodId: string): TerminalApi => ({
    open(onData, onClose) {
      opened.push(signInTerminalPath(agent, methodId))
      queueMicrotask(() => onData(`${ESC}[2mVisit https://claude.ai/oauth/authorize?x=1${ESC}[0m\r\nPaste code here: `))
      return { ready: Promise.resolve(), write: () => undefined, resize: () => undefined, close: () => onClose?.() }
    },
  })
  renderWith(api, { signIn: { terminal } })
  emit({ type: "agents", defaultAgent: "claude", agents: [claude] })
  await openSettings()
  fireEvent.click(await screen.findByRole("button", { name: "Claude Subscription" }))
  await waitFor(() => expect(opened).toEqual(["/auth/claude/terminal?method=subscription-login"]))

  const row = screen.getByRole("region", { name: "Sign in to Claude Code" })
  expect(within(row).getAllByRole("heading")).toHaveLength(1)
  expect(within(row).getByRole("heading", { name: "Claude Code" })).toBeTruthy()
  expect(within(row).getByText("Claude Code uses your own account, not your workspace's.")).toBeTruthy()
  expect(within(row).getByLabelText("Sign-in output")).toBeTruthy()
  expect(within(row).queryByRole("button", { name: "Claude Subscription" })).toBeNull()
  expect(within(row).queryByText(/^Sign in to Claude Code$/)).toBeNull()

  const link = await screen.findByRole("link", { name: "https://claude.ai/oauth/authorize?x=1" })
  expect(link.getAttribute("rel")).toBe("noopener noreferrer")
  expect(screen.getByRole("textbox", { name: "Sign-in input" })).toBeTruthy()
})

function failedTerminal(): TerminalApi {
  return {
    open(_onData, onClose) {
      const ready = Promise.withResolvers<void>()
      queueMicrotask(() => {
        onClose?.({ opened: false, code: 1006, reason: "" })
        ready.reject(new Error("Couldn't connect"))
      })
      return { ready: ready.promise, write: () => false, resize: () => undefined, close: () => undefined }
    },
  }
}

test("a failed terminal connection returns to the available sign-in method", async () => {
  const { api, emit } = channel()
  renderWith(api, { signIn: { terminal: failedTerminal } })
  emit({ type: "agents", defaultAgent: "claude", agents: [claude] })
  await openSettings()
  fireEvent.click(await screen.findByRole("button", { name: "Claude Subscription" }))
  expect(await screen.findByRole("button", { name: "Claude Subscription" })).toBeTruthy()
  expect(await screen.findByText(/Sign-in didn.t finish/i)).toBeTruthy()
})

test("a method that is neither terminal nor device code is one button", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [{ ...codex, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }] }] })
  await openSettings()

  const row = await screen.findByRole("region", { name: "Sign in to Codex" })
  const buttons = within(row).getAllByRole("button")
  expect(buttons.map((button) => button.textContent)).toEqual(["ChatGPT"])
  const [only] = buttons
  if (!only) throw new Error("expected one method button")
  fireEvent.click(only)
  expect(sent).toContainEqual({ type: "authenticate", agent: "codex", methodId: "chat-gpt" })
})

test("a task started before sign-in starts again once sign-in succeeds", () => {
  const { api, sent, emit } = channel()
  const { workspace, stop } = createRoot((dispose) => ({ workspace: createWorkspace(api), stop: dispose }))
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  workspace.start("codex", { text: "Draft the launch email", attachments: [] })
  const first = sent.find((message) => message.type === "session.new")
  if (first?.type !== "session.new") throw new Error("missing session creation")
  emit({ type: "error", agent: "codex", operation: "session.new", requestId: first.requestId, code: "auth-required", message: "Authentication required" })
  emit({ type: "authenticated", agent: "codex", methodId: "chat-gpt-device-code", ok: true })
  flush()
  const requests = sent.filter((m) => m.type === "session.new")
  expect(requests).toMatchObject([
    { type: "session.new", agent: "codex", title: "Draft the launch email" },
    { type: "session.new", agent: "codex", title: "Draft the launch email" },
  ])
  expect(requests[0]?.requestId).not.toBe(requests[1]?.requestId)
  stop()
})

const managedCodex: AgentInfo = {
  ...codex,
  accountManagement: true,
  authMethods: [{ id: "chat-gpt-device-code", name: "Continue with ChatGPT" }],
  providerAccount: { state: "signed-out", provider: "chatgpt" },
}

const connectedCodex: AgentInfo = {
  ...managedCodex,
  needsSignIn: false,
  providerAccount: {
    state: "signed-in",
    provider: "chatgpt",
    email: "user@example.test",
    workspace: "Personal",
    plan: "plus",
    usage: {
      checkedAt: "2026-11-30T01:00:00Z",
      windows: [
        { id: "primary", usedPercent: 33, windowMinutes: 300, resetsAt: "2026-11-30T05:00:00Z" },
        { id: "secondary", usedPercent: 85, windowMinutes: 10080, resetsAt: "2026-12-07T01:00:00Z" },
      ],
    },
  },
}

test("managed Codex uses actual account state rather than an open transport", async () => {
  const { api, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [{ ...managedCodex, connected: true, needsSignIn: false }] })
  await openSettings()
  const row = screen.getByRole("region", { name: "Sign in to Codex" })
  expect(within(row).getByText("Not signed in")).toBeTruthy()
  expect(within(row).getByRole("button", { name: "Continue with ChatGPT" })).toBeTruthy()
  expect(within(row).queryByText("Signed in", { exact: true })).toBeNull()
})

test("connected Codex shows actual plan, usage and native disconnect without vault reset", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [connectedCodex] })
  await openSettings()
  const row = screen.getByRole("region", { name: "Sign in to Codex" })
  expect(within(row).getByText("user@example.test")).toBeTruthy()
  expect(within(row).getByText("ChatGPT Plus")).toBeTruthy()
  expect(within(row).getByRole("meter", { name: "Codex 5-hour limit" }).getAttribute("aria-valuenow")).toBe("33")
  expect(within(row).getByRole("meter", { name: "Codex weekly limit" }).getAttribute("aria-valuenow")).toBe("85")
  expect(within(row).getAllByText(/Resets /)).toHaveLength(2)
  expect(within(row).queryByRole("button", { name: "Continue with ChatGPT" })).toBeNull()
  const manage = within(row).getByRole("link", { name: "Manage subscription" })
  expect(manage.getAttribute("href")).toBe("https://chatgpt.com/#settings/Usage")
  expect(manage.getAttribute("rel")).toBe("noopener noreferrer")
  sent.splice(0)
  fireEvent.click(within(row).getByRole("button", { name: "Refresh usage" }))
  expect(sent).toContainEqual({ type: "account.refresh", agent: "codex" })
  await within(row).findByRole("button", { name: "Refreshing…" })
  emit({ type: "account.result", agent: "codex", operation: "account.refresh", ok: true })
  const disconnect = await within(row).findByRole("button", { name: "Disconnect" })
  await waitFor(() => expect((disconnect as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(disconnect)
  expect(await within(row).findByText(/Your saved tasks stay here/)).toBeTruthy()
  expect(sent.some((message) => message.type === "account.logout")).toBe(false)
  fireEvent.click(await within(row).findByRole("button", { name: "Disconnect account" }))
  expect(sent).toContainEqual({ type: "account.logout", agent: "codex" })
  expect(sent.some((message) => message.type === "vault.reset")).toBe(false)
  emit({ type: "agents", defaultAgent: "codex", agents: [managedCodex] })
  emit({ type: "account.result", agent: "codex", operation: "account.logout", ok: true })
  await within(row).findByRole("button", { name: "Continue with ChatGPT" })
  expect(within(row).queryByText("user@example.test")).toBeNull()
  expect(within(row).queryAllByRole("meter")).toHaveLength(0)
})

test("managed device flow keeps the code and cancellation available after opening ChatGPT", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [managedCodex] })
  await openSettings()
  fireEvent.click(await screen.findByRole("button", { name: "Continue with ChatGPT" }))
  emit({ type: "elicitation", agent: "codex", requestId: "device", message: "Sign in to ChatGPT and enter this code: ABCD-1234", url: "https://auth.openai.com/codex/device" })
  const link = await screen.findByRole("link", { name: "Open link" })
  link.addEventListener("click", (event) => event.preventDefault())
  fireEvent.click(link)
  await screen.findByText(/Finish signing in on auth.openai.com/)
  expect(screen.getByText("ABCD-1234")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(sent).toContainEqual({ type: "account.cancel", agent: "codex" })
  emit({ type: "account.result", agent: "codex", operation: "account.cancel", ok: true })
  emit({ type: "elicitation.done", agent: "codex", requestId: "device" })
  emit({ type: "authenticated", agent: "codex", methodId: "chat-gpt-device-code", ok: false })
  await screen.findByRole("button", { name: "Continue with ChatGPT" })
  expect(screen.queryByText(/Sign-in didn't finish/)).toBeNull()
})

test("unavailable limits are not displayed as zero and connection remains usable", async () => {
  const { api, emit } = channel()
  renderWith(api)
  emit({
    type: "agents", defaultAgent: "codex",
    agents: [{ ...connectedCodex, providerAccount: { state: "signed-in", provider: "chatgpt", plan: "plus", usage: { checkedAt: "2026-11-30T01:00:00Z", windows: [], unavailable: true } } }],
  })
  await openSettings()
  expect(await screen.findByText("ChatGPT didn't report usage. Your account is still connected.")).toBeTruthy()
  expect(screen.queryAllByRole("meter")).toHaveLength(0)
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy()
})

test("provider account actions are discoverable and confirmation can be dismissed without sign-out", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [connectedCodex] })
  await openSettings()
  const ui = createAgent()
  const labels = ui.snapshot().filter((entry) => !entry.offPage && entry.component !== "more").map((entry) => entry.label)
  expect(labels).toContain("Refresh usage")
  expect(labels).toContain("Disconnect")
  const action = await ui.act({ steps: [{ ref: "Disconnect", action: "press" }] })
  expect(action.ok, action.error?.message).toBe(true)
  await screen.findByRole("button", { name: "Disconnect account" })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })))
  fireEvent.keyDown(document, { key: "Escape" })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Disconnect" })))
  expect(sent.some((message) => message.type === "account.logout")).toBe(false)
})

test("a background usage refresh does not finish a pending disconnect", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [connectedCodex] })
  await openSettings()
  expect(sent).toContainEqual({ type: "account.refresh", agent: "codex" })
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }))
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect account" }))
  await screen.findByText("Disconnecting…")
  emit({ type: "account.result", agent: "codex", operation: "account.refresh", ok: true })
  flush()
  expect(screen.getByText("Disconnecting…")).toBeTruthy()
  expect((screen.getByRole("button", { name: "Disconnect" }) as HTMLButtonElement).disabled).toBe(true)
})
