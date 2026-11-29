import { desktopControlMessage, type Loftd } from "@loftbox/shared/api"
import { render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { reportDesktopControl } from "./fixtures/desktop-viewer.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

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

test("a tab the desktop let in shows the hand-back banner and button", async () => {
  renderApp()
  await openDesktop()
  screen.getByRole("button", { name: "Take control" }).click()
  reportDesktopControl("held")

  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
  expect(screen.getByText("You're in control. Loft can look but won't click or type.")).toBeTruthy()
  expect(screen.getByRole("region", { name: "Desktop control" })).toBeTruthy()
})

test("a tab refused the lock reads as watching, with Take control and no hand-back banner", async () => {
  renderApp()
  await openDesktop()
  screen.getByRole("button", { name: "Take control" }).click()
  reportDesktopControl("refused")

  expect(await screen.findByText("Someone else is controlling this desktop.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()
  expect(handBack()).toBeNull()
  expect(screen.queryByRole("region", { name: "Desktop control" })).toBeNull()
})

test("a lock another tab holds never becomes this tab's control", async () => {
  const status = statusFor(true)
  renderApp(status.loftd)
  await openDesktop()
  await waitFor(() => expect(status.polls()).toBeGreaterThan(0))

  expect(handBack()).toBeNull()
  expect(screen.queryByRole("region", { name: "Desktop control" })).toBeNull()
  expect(screen.getByRole("button", { name: "Take control" })).toBeTruthy()

  screen.getByRole("button", { name: "Take control" }).click()
  reportDesktopControl("refused")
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

test("the workspace popover names the desktop's browser, never Browser on its own", async () => {
  renderApp()
  await openDesktop()
  screen.getByRole("button", { name: "Workspace details" }).click()

  expect(await screen.findByText("Desktop browser")).toBeTruthy()
  expect(screen.queryByText("Browser")).toBeNull()
  expect(screen.getByText("Files and the desktop stay here between visits.")).toBeTruthy()
})
