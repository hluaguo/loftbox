import { createDesktopApi, desktopControlMessage, type Loftd } from "@loftbox/shared/api"
import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { flush } from "solid-js"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { reportDesktopControl } from "./fixtures/desktop-viewer.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import { setViewportWidth } from "./viewport.ts"

function renderApp(loftd: Loftd = createTestLoftd({ delayScale: 0 })) {
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
}

function statusFor(control: boolean): { loftd: Loftd; polls: () => number } {
  const loftd = createTestLoftd({ delayScale: 0 })
  let polls = 0
  return {
    loftd: {
      ...loftd,
      status: {
        get: async () => {
          polls += 1
          const status = await loftd.status.get()
          return { ...status, desktop: { ...status.desktop, control } }
        },
      },
    },
    polls: () => polls,
  }
}

async function openDesktop(): Promise<HTMLIFrameElement> {
  const recent = await screen.findByRole("region", { name: "Recent" })
  const rows = within(recent)
    .getAllByRole("button", { name: /Q3 sales summary/ })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
  const [row] = rows
  if (!row) throw new Error("no Q3 sales summary row")
  row.click()
  const show = await screen.findByRole("button", { name: "Show desktop and files" })
  show.click()
  return (await screen.findByTitle("Workspace desktop")) as HTMLIFrameElement
}

const handBack = () => screen.queryByRole("button", { name: "Hand back to Loft" })

async function takeControl(frame: HTMLIFrameElement) {
  screen.getByRole("button", { name: "Take control" }).click()
  await waitFor(() => expect(frame.getAttribute("src")).toContain("control=1"))
}

test("a tab the desktop let in shows the hand-back banner and button", async () => {
  renderApp()
  const frame = await openDesktop()
  await takeControl(frame)
  reportDesktopControl("held", frame)

  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
  expect(screen.getByText("You're in control. Loft can look but won't click or type.")).toBeTruthy()
  expect(screen.getByRole("region", { name: "Desktop control" })).toBeTruthy()
})

test("a tab refused the lock reads as watching, with Take control and no hand-back banner", async () => {
  renderApp()
  const frame = await openDesktop()
  await takeControl(frame)
  reportDesktopControl("refused", frame)

  expect(await screen.findByText("Someone else is controlling this desktop.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()
  expect(handBack()).toBeNull()
  expect(screen.queryByRole("region", { name: "Desktop control" })).toBeNull()
})

test("a lock another tab holds never becomes this tab's control", async () => {
  const status = statusFor(true)
  renderApp(status.loftd)
  const frame = await openDesktop()
  await waitFor(() => expect(status.polls()).toBeGreaterThan(0))

  expect(handBack()).toBeNull()
  expect(screen.queryByRole("region", { name: "Desktop control" })).toBeNull()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()

  await takeControl(frame)
  reportDesktopControl("refused", frame)
  expect(await screen.findByText("Someone else is controlling this desktop.")).toBeTruthy()
  expect(handBack()).toBeNull()
})

test("a tab that is only watching names the desktop and offers control", async () => {
  renderApp()
  await openDesktop()
  reportDesktopControl("watching")

  expect(await screen.findByText("Loft's desktop")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()
  expect(handBack()).toBeNull()
  expect(screen.getByText("The desktop's browser is separate from your own — sign-ins stay inside your workspace.")).toBeTruthy()
})

test("a control report from another origin is not this pane's state", async () => {
  renderApp()
  await openDesktop()
  window.dispatchEvent(
    new MessageEvent("message", { data: desktopControlMessage("held"), origin: "https://elsewhere.example" }),
  )
  expect(handBack()).toBeNull()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()
})

test("Take control asks the viewer again even when this tab already asked", async () => {
  renderApp()
  const frame = await openDesktop()
  expect(frame.getAttribute("src")).not.toContain("control=1")

  screen.getByRole("button", { name: "Take control" }).click()
  await waitFor(() => expect(frame.getAttribute("src")).toBe("/desktop/?control=1&attempt=1"))

  screen.getByRole("button", { name: "Take control" }).click()
  await waitFor(() => expect(frame.getAttribute("src")).toBe("/desktop/?control=1&attempt=2"))
})

test("watching is passive and a failed explicit desktop wake can be retried", async () => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const requests: string[] = []
  const desktop = createDesktopApi({ fetch: (url) => {
    requests.push(url)
    return requests.length === 1 ? first.promise : second.promise
  } })
  renderApp({ ...createTestLoftd({ delayScale: 0 }), desktop })
  const frame = await openDesktop()
  expect(requests).toEqual([])
  screen.getByRole("button", { name: "Take control" }).click()
  const pending = await screen.findByRole("button", { name: "Starting…" })
  pending.click()
  expect(requests).toEqual(["/desktop/wake"])
  expect(frame.getAttribute("src")).toBe("/desktop/")

  first.resolve(Response.json({ error: "cannot start desktop" }, { status: 503 }))
  const retry = await screen.findByRole("button", { name: "Retry" })
  expect(screen.getByRole("alert").textContent).toContain("Couldn't start the desktop.")
  retry.click()
  await waitFor(() => expect(requests).toEqual(["/desktop/wake", "/desktop/wake"]))
  second.resolve(new Response(null, { status: 202 }))
  await waitFor(() => expect(frame.getAttribute("src")).toBe("/desktop/?control=1&attempt=1"))
})

test("moving the desktop pane across layouts keeps one iframe and waits for its fresh control report", async () => {
  setViewportWidth(1300)
  renderApp()
  const frame = await openDesktop()
  screen.getByRole("button", { name: "Take control" }).click()
  await waitFor(() => expect(frame.getAttribute("src")).toBe("/desktop/?control=1&attempt=1"))
  reportDesktopControl("held", frame)
  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()

  setViewportWidth(900)
  window.dispatchEvent(new Event("resize"))
  await waitFor(() => {
    expect(document.querySelectorAll('iframe[title="Workspace desktop"]')).toHaveLength(1)
    expect(screen.getByTitle("Workspace desktop").getAttribute("src")).toBe("/desktop/?control=1&attempt=2")
    expect(handBack()).toBeNull()
  })
  const moved = screen.getByTitle("Workspace desktop") as HTMLIFrameElement
  expect(moved).toBe(frame)
  window.dispatchEvent(new MessageEvent("message", { data: desktopControlMessage("held", 1), origin: window.location.origin, source: moved.contentWindow }))
  flush()
  expect(handBack()).toBeNull()
  reportDesktopControl("held", moved)
  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
})

test("the workspace popover names the desktop's browser, never Browser on its own", async () => {
  renderApp()
  await openDesktop()
  screen.getByRole("button", { name: "Workspace details" }).click()

  expect(await screen.findByText("Desktop browser")).toBeTruthy()
  expect(screen.queryByText("Browser")).toBeNull()
  expect(screen.getByText("Files and the desktop stay here between visits.")).toBeTruthy()
})
