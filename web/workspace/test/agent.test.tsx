import { render, screen, waitFor } from "@solidjs/testing-library"
import { createAgent } from "@ui-sdk/solid/agent"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { reportDesktopControl } from "./fixtures/desktop-viewer.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

const agent = createAgent()

test("an agent can inspect and operate the workspace controls", async () => {
  render(() => (
    <LoftdContext value={createTestLoftd({ delayScale: 0 })}>
      <App />
    </LoftdContext>
  ))
  await screen.findByText("Q3 sales summary")
  screen.getByRole("button", { name: "Show desktop and files" }).click()
  await screen.findByRole("tablist", { name: "Workspace" })

  const checkNamed = () => {
    const components = agent.snapshot().filter((entry) => !entry.offPage && entry.component !== "more")
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy()
    }
    const labels = components.map((entry) => entry.label)
    expect(labels.length, "controls should have unique accessible names").toBe(new Set(labels).size)
    return labels
  }

  const initialLabels = checkNamed()
  for (const label of [
    "New task",
    "Search tasks",
    "Message Loft",
    "Attach files",
    "Workspace details",
    "Workspace",
    "Close panel",
    "Take control",
    "Task actions for Q3 sales summary",
  ]) {
    expect(initialLabels, `${label} is missing from the snapshot`).toContain(label)
  }

  const takeControl = await agent.act({
    steps: [
      { ref: "Take control", action: "press" },
      { ref: "Message Loft", action: "setValue", args: ["Draft a summary"] },
      { ref: "Workspace", action: "setValue", args: ["files"] },
    ],
  })
  expect(takeControl.ok, takeControl.error?.message).toBe(true)
  reportDesktopControl("held")
  await waitFor(() => expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true"))
  expect((screen.getByRole("textbox", { name: "Message Loft" }) as HTMLTextAreaElement).value).toBe("Draft a summary")

  await screen.findByRole("list", { name: "Workspace files" })
  const fileLabels = checkNamed()
  expect(fileLabels).toContain("Upload files")
  expect(fileLabels).toContain("Delete q3-sales-summary.md")

  const backToDesktop = await agent.act({
    steps: [{ ref: "Workspace", action: "setValue", args: ["desktop"] }],
  })
  expect(backToDesktop.ok, backToDesktop.error?.message).toBe(true)
  expect(await screen.findByRole("button", { name: "Hand back to Loft" })).toBeTruthy()
})
