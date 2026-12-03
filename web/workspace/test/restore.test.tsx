import type { AcpChannel, AgentInfo, ClientMessage, ConnectionPhase, Loftd, ServerMessage, SessionSummary } from "@loftbox/shared/api"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { workspaceStorageKey } from "../src/state/storage.ts"
import { TEST_TENANT } from "./fixtures/fake-status.ts"

const PLACE_KEY = workspaceStorageKey("loftbox:place:v1", TEST_TENANT)
const SETTLED_KEY = workspaceStorageKey("loftbox:settled:v1", TEST_TENANT)
const CREATED = "2026-01-02T03:04:05.000Z"

const loft: AgentInfo = { name: "loft", label: "Loft", default: true, signIn: "gateway", ready: true, connected: true }

function summary(id: string, title: string, agent = "loft"): SessionSummary {
  return { id, agent, title, created: CREATED, updated: CREATED, busy: false }
}

function channel() {
  const sent: ClientMessage[] = []
  const listeners = new Set<(message: ServerMessage) => void>()
  const phases = new Set<(phase: ConnectionPhase) => void>()
  const api: AcpChannel = {
    send: (message) => {
      sent.push(message)
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => undefined,
    onPhase: (listener) => {
      phases.add(listener)
      return () => phases.delete(listener)
    },
  }
  const emit = (message: ServerMessage) => {
    for (const listener of listeners) listener(message)
  }
  const setPhase = (phase: ConnectionPhase) => {
    for (const listener of phases) listener(phase)
  }
  return { api, sent, emit, setPhase }
}

function renderApp(api: AcpChannel) {
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), sessions: api }
  return render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
}

type StoredPlace = { readonly task: string | null; readonly agent: string | null; readonly view: string | null }

function storePlace(place: StoredPlace | null): void {
  if (place === null) localStorage.removeItem(PLACE_KEY)
  else localStorage.setItem(PLACE_KEY, JSON.stringify(place))
}

function storedPlace(): StoredPlace | null {
  const raw = localStorage.getItem(PLACE_KEY)
  if (raw === null) return null
  return JSON.parse(raw) as StoredPlace
}

function taskRows(pattern: RegExp): HTMLElement[] {
  return screen
    .queryAllByRole("button", { name: pattern })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
}

async function taskRow(pattern: RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const [row] = taskRows(pattern)
    if (!row) throw new Error(`No task row matched ${String(pattern)}`)
    return row
  })
}

function selectedTaskTab(pattern: RegExp): HTMLElement {
  const tabs = screen.getByRole("tablist", { name: "Open in this task" })
  return within(tabs).getByRole("tab", { name: pattern })
}

function welcome(): HTMLElement | null {
  return screen.queryByRole("heading", { name: "What should we work on?" })
}

function arrive(emit: (message: ServerMessage) => void, sessions: readonly SessionSummary[]): void {
  emit({ type: "agents", defaultAgent: "loft", agents: [loft] })
  emit({ type: "sessions", sessions: [...sessions] })
}

test("a stored task opens once sessions arrives, and the restore sends no prompt", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, sent, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])

  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))
  expect(await taskRow(/Q3 sales summary/)).toBeTruthy()
  expect(welcome()).toBeNull()
  expect(sent).toContainEqual(expect.objectContaining({ type: "session.attach", id: "s-sales", requestId: expect.any(String) }))
  expect(sent.filter((message) => message.type === "prompt" || message.type === "session.new")).toEqual([])
})

test("nothing is restored, and nothing is forgotten, before the first sessions frame", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, sent, emit } = channel()
  renderApp(api)

  emit({ type: "agents", defaultAgent: "loft", agents: [loft] })
  await waitFor(() => expect(taskRows(/Q3 sales summary/)).toEqual([]))

  expect(welcome()).toBeTruthy()
  expect(sent.filter((message) => message.type === "session.attach")).toEqual([])
  expect(storedPlace()).toEqual({ task: "s-sales", agent: "loft", view: null })

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))
})

test("a stored id that no longer exists falls back to New task silently", async () => {
  storePlace({ task: "s-deleted", agent: "loft", view: null })
  const { api, sent, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await taskRow(/Q3 sales summary/)

  expect(welcome()).toBeTruthy()
  expect(sent.filter((message) => message.type === "session.attach")).toEqual([])
  expect(storedPlace()).toBeNull()
})

test("a stored task from another agent is not restored", async () => {
  storePlace({ task: "s-sales", agent: "claude", view: null })
  const { api, sent, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await taskRow(/Q3 sales summary/)

  expect(welcome()).toBeTruthy()
  expect(sent.filter((message) => message.type === "session.attach")).toEqual([])
  expect(storedPlace()).toBeNull()
})

test("a stored view opens again with the task it was opened on", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: "settings" })
  const { api, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])

  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy()
  await waitFor(() => expect(selectedTaskTab(/^Settings$/).getAttribute("aria-selected")).toBe("true"))
  expect(selectedTaskTab(/Q3 sales summary/)).toBeTruthy()
  expect(storedPlace()).toEqual({ task: "s-sales", agent: "loft", view: "settings" })
})

test("switching tasks stores the open task, and New task clears it", async () => {
  renderApp(createTestLoftd({ delayScale: 0 }).sessions)

  ;(await taskRow(/Q3 sales summary/)).click()
  await waitFor(() => expect(storedPlace()).toEqual({ task: "s-sales", agent: "loft", view: null }))

  ;(await taskRow(/Competitor pricing/)).click()
  await waitFor(() => expect(storedPlace()).toEqual({ task: "s-pricing", agent: "loft", view: null }))

  screen.getByRole("button", { name: "New task" }).click()
  await waitFor(() => expect(storedPlace()).toBeNull())
  expect(welcome()).toBeTruthy()
})

test("a reload returns you to the task you were on", async () => {
  renderApp(createTestLoftd({ delayScale: 0 }).sessions)
  ;(await taskRow(/Q3 sales summary/)).click()
  await waitFor(() => expect(storedPlace()).toEqual({ task: "s-sales", agent: "loft", view: null }))

  cleanup()
  renderApp(createTestLoftd({ delayScale: 0 }).sessions)

  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))
  expect(welcome()).toBeNull()
})

test("a finished turn on the restored task raises no new-result dot", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await taskRow(/Q3 sales summary/)

  emit({ type: "turn", id: "s-sales", status: "started", busy: true })
  emit({ type: "turn", id: "s-sales", status: "finished", stopReason: "end_turn", busy: false })
  await waitFor(() => expect(screen.queryByText("Working")).toBeNull())

  expect(screen.queryByText("New result")).toBeNull()
})

test("the restored task survives a reconnect and is re-attached", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, sent, emit, setPhase } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))

  sent.length = 0
  setPhase("reconnecting")
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))
  setPhase("live")
  await waitFor(() => expect(sent).toContainEqual({ type: "sessions.list" }))
  expect(sent.filter((message) => message.type === "session.attach")).toEqual([])
  emit({ type: "sessions", sessions: [summary("s-sales", "Q3 sales summary")] })

  await waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ type: "session.attach", id: "s-sales", requestId: expect.any(String) })))
  expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true")
})

test("a restored task that was settled stays under Settled", async () => {
  localStorage.setItem(SETTLED_KEY, JSON.stringify({ "s-sales": true }))
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary"), summary("s-pricing", "Competitor pricing")])
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))

  expect(screen.getByRole("button", { name: "Settled (1)" })).toBeTruthy()
  const recent = screen.getByRole("region", { name: "Recent" })
  expect(within(recent).queryAllByRole("button", { name: /Q3 sales summary/ }).filter((row) => !(row.getAttribute("aria-label") ?? "").startsWith("Task actions for "))).toEqual([])
})

test("signing out clears the stored place before the form leaves the page", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: null })
  const { api, emit } = channel()
  renderApp(api)

  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))

  const form = document.createElement("form")
  form.method = "post"
  form.action = "/_loftbox/logout"
  document.body.append(form)
  fireEvent.submit(form)

  await waitFor(() => expect(storedPlace()).toBeNull())
  form.remove()
})

test("a retired routines view restores its task without sending work", async () => {
  storePlace({ task: "s-sales", agent: "loft", view: "routines" })
  const { api, sent, emit } = channel()
  renderApp(api)
  arrive(emit, [summary("s-sales", "Q3 sales summary")])
  await waitFor(() => expect(selectedTaskTab(/Q3 sales summary/).getAttribute("aria-selected")).toBe("true"))
  expect(screen.queryByRole("tab", { name: "Routines" })).toBeNull()
  expect(sent.filter((message) => message.type === "prompt" || message.type === "session.new")).toEqual([])
})

test("large histories keep the restored task visible and searchable beyond the first page", async () => {
  const sessions = Array.from({ length: 75 }, (_, i) => ({
    ...summary(`s-${i}`, `History task ${i}`),
    updated: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  }))
  storePlace({ task: "s-0", agent: "loft", view: null })
  const { api, emit } = channel()
  renderApp(api)
  arrive(emit, sessions)
  await taskRow(/^History task 0\b/)
  expect(taskRows(/^History task /)).toHaveLength(31)
  expect(taskRows(/^History task 40\b/)).toHaveLength(0)
  fireEvent.click(screen.getByRole("button", { name: "Show more tasks" }))
  await taskRow(/^History task 40\b/)
  fireEvent.input(screen.getByRole("textbox", { name: "Search tasks" }), { target: { value: "History task 3" } })
  await taskRow(/^History task 3\b/)
  emit({ type: "sessions", sessions: [summary("new", "History task 300")] })
  await taskRow(/^History task 300\b/)
  expect(taskRows(/^History task /)).toHaveLength(1)
})
