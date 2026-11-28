import type { AcpChannel, AgentInfo, ClientMessage, Loftd, ServerMessage, TerminalApi } from "@loftbox/shared/api"
import { signInTerminalPath } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createRoot, flush } from "solid-js"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { createWorkspace } from "../src/state/workspace.ts"
import { LoftdContext } from "../src/loftd-context.ts"
import { plainTerminalText, signInMethods } from "../src/views/sign-in.tsx"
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
  authMethods: [{ id: "claude-ai-login", name: "Claude Subscription", type: "terminal", args: ["--cli", "auth", "login", "--claudeai"] }],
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
  expect(signInMethods(claude).map((m) => m.id)).toEqual(["claude-ai-login"])
  expect(signInMethods({ ...codex, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }] }).map((m) => m.id)).toEqual(["chat-gpt"])
})

test("device-code sign-in shows the link, answers it, and reports signed in", async () => {
  const { api, sent, emit } = channel()
  renderWith(api)
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  await openSettings()

  const card = await screen.findByRole("region", { name: "Sign in to Codex" })
  expect(card.textContent).toContain("uses your own account")
  expect(screen.queryByRole("button", { name: "API Key" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "ChatGPT (device code)" }))
  expect(sent).toContainEqual({ type: "authenticate", agent: "codex", methodId: "chat-gpt-device-code" })
  await waitFor(() => expect(screen.getAllByText("Signing in…").length).toBeGreaterThan(0))

  emit({ type: "elicitation", agent: "codex", requestId: "r1", message: "Sign in to ChatGPT and enter this code: ABCD-1234", url: "https://auth.openai.com/codex/device" })
  await screen.findByText(/ABCD-1234/)
  const link = screen.getByRole("link", { name: "Open auth.openai.com" })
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

test("a terminal method opens the sign-in terminal for that agent and method", async () => {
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
  await waitFor(() => expect(opened).toEqual(["/auth/claude/terminal?method=claude-ai-login"]))
  const link = await screen.findByRole("link", { name: "https://claude.ai/oauth/authorize?x=1" })
  expect(link.getAttribute("rel")).toBe("noopener noreferrer")
  expect(screen.getByRole("textbox", { name: "Sign-in input" })).toBeTruthy()
})

test("a task started before sign-in starts again once sign-in succeeds", () => {
  const { api, sent, emit } = channel()
  const { workspace, stop } = createRoot((dispose) => ({ workspace: createWorkspace(api), stop: dispose }))
  emit({ type: "agents", defaultAgent: "codex", agents: [codex] })
  workspace.start("codex", { text: "Draft the launch email", attachments: [] })
  emit({ type: "error", message: "session/new codex: acp rpc -32000: Authentication required" })
  emit({ type: "authenticated", agent: "codex", methodId: "chat-gpt-device-code", ok: true })
  flush()
  expect(sent.filter((m) => m.type === "session.new")).toEqual([
    { type: "session.new", agent: "codex", title: "Draft the launch email" },
    { type: "session.new", agent: "codex", title: "Draft the launch email" },
  ])
  stop()
})
