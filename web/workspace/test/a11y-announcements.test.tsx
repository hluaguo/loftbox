import type { AgentInfo, Connector, ConnectorState, ConnectorsApi, Loftd } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { createSignal, createStore } from "solid-js"
import { expect, test } from "vitest"
import { ClipboardContext } from "@loftbox/shared/ui/clipboard"
import { LoftdContext } from "../src/loftd-context.ts"
import { emptyView, type SignInState, type TimelineItem } from "../src/state/workspace.ts"
import { Composer, Conversation, type Draft, emptyDraft } from "../src/views/conversation.tsx"
import { Connectors } from "../src/views/connectors.tsx"
import { FilePreview } from "../src/views/file-preview.tsx"
import { Settings } from "../src/views/settings.tsx"
import { createFakeClipboard } from "./fixtures/fake-clipboard.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

function noop(): void {
  return undefined
}

function regionTexts(): readonly string[] {
  return screen.getAllByRole("status").map((region) => region.textContent ?? "")
}

function announced(): readonly string[] {
  return regionTexts().filter((text) => text !== "")
}

function expectPolite(): void {
  for (const region of screen.getAllByRole("status")) expect(region.getAttribute("aria-live")).toBe("polite")
}

function loftdWith(overrides: Partial<Loftd>): Loftd {
  return { ...createTestLoftd({ delayScale: 0 }), ...overrides }
}

type ConnectorFeed = { readonly api: ConnectorsApi; readonly set: (state: ConnectorState) => void }

function connectorFeed(): ConnectorFeed {
  let list: readonly Connector[] = [{ id: "hubspot", name: "HubSpot", description: "Look up contacts", state: "available" }]
  const listeners = new Set<() => void>()
  return {
    api: {
      list: async () => list,
      connect: async () => undefined,
      requestAccess: async () => undefined,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    set(state) {
      list = list.map((connector) => ({ ...connector, state }))
      for (const listener of listeners) listener()
    },
  }
}

test("a connector's state change is announced, and the first paint is silent", async () => {
  const feed = connectorFeed()
  render(() => (
    <LoftdContext value={loftdWith({ connectors: feed.api })}>
      <Connectors />
    </LoftdContext>
  ))
  await screen.findByText("HubSpot")
  expectPolite()
  await waitFor(() => expect(announced()).toEqual([]))
  feed.set("connecting")
  await waitFor(() => expect(announced()).toEqual(["Signing in to HubSpot."]))
  feed.set("connected")
  await waitFor(() => expect(announced()).toEqual(["HubSpot is connected."]))
})

const account: AgentInfo = { name: "claude", label: "Claude Code", signIn: "user" }

function settingsHarness() {
  const [state, setState] = createStore<{ signIn: Record<string, SignInState>; agents: AgentInfo[] }>({ signIn: {}, agents: [{ ...account }] })
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Settings
        agents={state.agents}
        signIn={state.signIn}
        vaults={{}}
        prompts={[]}
        agent={null}
        onSignInAgain={noop}
        onMethod={noop}
        onTerminal={noop}
        onAnswer={noop}
      />
    </LoftdContext>
  ))
  return setState
}

test("the sign-in state is announced when it changes, and the first paint is silent", async () => {
  const setState = settingsHarness()
  await screen.findByRole("status")
  expectPolite()
  expect(announced()).toEqual([])
  setState((draft) => {
    draft.signIn.claude = { busy: true, error: null }
  })
  await waitFor(() => expect(announced()).toEqual(["Claude Code is signing in."]))
  setState((draft) => {
    draft.signIn.claude = { busy: false, error: null }
    const agent = draft.agents[0]
    if (agent) Reflect.set(agent, "connected", true)
  })
  await waitFor(() => expect(announced()).toEqual(["Claude Code is signed in."]))
})

function agentTurn(): readonly TimelineItem[] {
  return [
    { kind: "user", key: "user-1", at: 0, text: "Write the report", attachments: [] },
    { kind: "agent", key: "agent-1", at: 1, text: "Here is the report." },
  ]
}

function conversation() {
  return render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <Conversation
        view={{ ...emptyView(), items: [...agentTurn()] }}
        agent="Loft"
        running={false}
        draft={emptyDraft}
        onDraft={noop}
        onSend={noop}
        onCancel={noop}
        onAnswer={noop}
        onConfigure={noop}
        onUnqueue={noop}
        onSendQueued={noop}
        onRetry={noop}
        onOpenFile={noop}
        onWatch={noop}
        awaitingApproval={false}
        commands={[]}
        takeover={false}
        onHandBack={noop}
        onTakeControl={noop}
      />
    </LoftdContext>
  ))
}

test("copying a reply is announced, and the first paint is silent", async () => {
  conversation()
  await waitFor(() => expect(regionTexts().length).toBeGreaterThan(0))
  expectPolite()
  await waitFor(() => expect(announced()).toEqual([]))
  fireEvent.click(screen.getByRole("button", { name: "Copy reply" }))
  await waitFor(() => expect(announced()).toEqual(["Copied."]))
})

test("a file's Copied and Couldn't copy are announced, and the first paint is silent", async () => {
  const clipboard = createFakeClipboard()
  render(() => (
    <ClipboardContext value={clipboard}>
      <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
        <FilePreview path="q3-sales-summary.md" onShowInFiles={noop} />
      </LoftdContext>
    </ClipboardContext>
  ))
  await screen.findByRole("status")
  expectPolite()
  expect(announced()).toEqual([])
  fireEvent.click(await screen.findByRole("button", { name: "Copy" }))
  await waitFor(() => expect(announced()).toEqual(["Copied."]))
  clipboard.refuse(new Error("blocked"))
  fireEvent.click(screen.getByRole("button", { name: "Copied" }))
  await waitFor(() => expect(announced()).toEqual(["Couldn't copy."]))
})

function composerHarness(loftd: Loftd, onSend: () => void) {
  const [draft, setDraft] = createSignal<Draft>(emptyDraft)
  render(() => (
    <LoftdContext value={loftd}>
      <Composer
        agent="Loft"
        running={false}
        config={[]}
        usage={null}
        draft={draft()}
        onDraft={setDraft}
        onSend={onSend}
        onCancel={noop}
        onConfigure={noop}
        commands={[]}
      />
    </LoftdContext>
  ))
}

test("an upload is announced while it runs and when it lands, and the first paint is silent", async () => {
  const gate = { resolve: noop }
  const upload = new Promise<void>((resolve) => {
    gate.resolve = resolve
  })
  const base = createTestLoftd({ delayScale: 0 })
  composerHarness(loftdWith({ files: { ...base.files, put: () => upload } }), noop)
  await screen.findByRole("status")
  expectPolite()
  expect(announced()).toEqual([])
  const picker = document.querySelector('input[type="file"]') as HTMLInputElement | null
  if (picker) fireEvent.change(picker, { target: { files: [new File(["body"], "meeting-notes.txt", { type: "text/plain" })] } })
  await waitFor(() => expect(announced()).toEqual(["Uploading meeting-notes.txt."]))
  gate.resolve()
  await waitFor(() => expect(announced()).toEqual(["Uploaded meeting-notes.txt."]))
})
