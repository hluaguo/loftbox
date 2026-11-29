import { render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"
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

test("the waking line shimmers calmly while the workspace starts", async () => {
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
  expect((line.getAttribute("class") ?? "").split(/\s+/)).toContain("ui-shimmer-text")
})
