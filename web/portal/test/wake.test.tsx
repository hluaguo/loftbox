import { render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test, vi } from "vitest"
import { createPortalApi } from "../src/api.ts"
import { App } from "../src/app.tsx"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

test("posts wake once and leaves for the portal when the workspace runs", async () => {
  let wakes = 0
  const api = createPortalApi(async (url) => {
    if (url === "/api/wake") {
      wakes += 1
      return json({ state: "queued" })
    }
    if (url === "/api/workspace") return json({ state: "running", enterUrl: "/" })
    throw new Error(`unexpected request ${url}`)
  })
  const navigated: string[] = []
  render(() => (
    <App
      path="/wake"
      api={api}
      navigate={(url) => {
        navigated.push(url)
      }}
    />
  ))
  await waitFor(() => expect(navigated).toEqual(["/"]))
  expect(wakes).toBe(1)
})

test("says what the workspace is doing while it starts", async () => {
  const api = createPortalApi(async (url) =>
    url === "/api/wake" ? json({ state: "queued" }) : json({ state: "starting" }),
  )
  render(() => (
    <App
      path="/wake"
      api={api}
      navigate={() => {
        throw new Error("should not navigate")
      }}
    />
  ))
  expect(await screen.findByText("Starting your workspace…")).toBeTruthy()
})

test("a wake failure says so once and offers Try again", async () => {
  let wakes = 0
  const api = createPortalApi(async (url) => {
    if (url === "/api/wake") {
      wakes += 1
      return wakes === 1 ? json({ error: "workspace unavailable" }, 403) : json({ state: "queued" })
    }
    return json({ state: "running", enterUrl: "/" })
  })
  const navigated: string[] = []
  render(() => (
    <App
      path="/wake"
      api={api}
      navigate={(url) => {
        navigated.push(url)
      }}
    />
  ))
  expect(await screen.findByText("Your workspace didn't start.")).toBeTruthy()
  screen.getByRole("button", { name: "Try again" }).click()
  await waitFor(() => expect(navigated).toEqual(["/"]))
  expect(wakes).toBe(2)
})

test("the waking line stays steady beside one spinner while the workspace starts", async () => {
  const api = createPortalApi(async (url) =>
    url === "/api/wake" ? json({ state: "queued" }) : json({ state: "starting" }),
  )
  render(() => (
    <App
      path="/wake"
      api={api}
      navigate={() => {
        throw new Error("should not navigate")
      }}
    />
  ))
  const line = await screen.findByText("Starting your workspace…")
  expect((line.getAttribute("class") ?? "").split(/\s+/)).not.toContain("ui-shimmer-text")
  expect(document.querySelectorAll(".animate-spin")).toHaveLength(1)
})

test("a queued workspace explains the memory wait and its queue position", async () => {
  const view = { state: "queued", queuePosition: 3, reason: "waiting for memory: the host has 1200 MiB available and a slot needs 3840 MiB" }
  const api = createPortalApi(async () => json(view))
  render(() => <App path="/wake" api={api} navigate={() => { throw new Error("queued workspace should not navigate") }} />)
  expect(await screen.findByText("Waiting for enough memory to start your workspace.")).toBeTruthy()
  expect(screen.getByText("Position 3 in the queue")).toBeTruthy()
})

test("wake polling stops after an expired portal session and offers sign-in", async () => {
  vi.useFakeTimers()
  let requests = 0
  const navigated: string[] = []
  const api = createPortalApi(async (url) => {
    if (url === "/api/wake") return json({ state: "queued" }, 202)
    requests += 1
    return json({ error: "not signed in" }, 401)
  })
  try {
    render(() => <App path="/wake" api={api} navigate={(url) => navigated.push(url)} />)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requests).toBe(1)
    expect(screen.queryByText("Waking your workspace…")).toBeNull()
    expect(screen.getByText("Your sign-in has expired.")).toBeTruthy()
    screen.getByRole("button", { name: "Sign in again" }).click()
    expect(navigated).toEqual(["/"])
  } finally {
    vi.useRealTimers()
  }
})

test("a transient workspace status connection failure retries without posting wake twice", async () => {
  vi.useFakeTimers()
  let wakes = 0
  let polls = 0
  const navigated: string[] = []
  const api = createPortalApi(async (url) => {
    if (url === "/api/wake") {
      wakes += 1
      return json({ state: "starting" })
    }
    polls += 1
    if (polls === 1) throw new Error("temporarily offline")
    return json({ state: "running" })
  })
  try {
    render(() => <App path="/wake" api={api} navigate={(url) => navigated.push(url)} />)
    await vi.advanceTimersByTimeAsync(50)
    expect(screen.getByText("Can't reach your workspace right now. Retrying…")).toBeTruthy()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(navigated).toEqual(["/"])
    expect(wakes).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})
