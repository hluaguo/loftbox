import type { Loftd } from "@loftbox/shared/api"
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { limitOf } from "../src/state/workspace.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"
import type { ScriptedChannel } from "./fixtures/scripted-channel.ts"

function renderApp(loftd: Loftd = createTestLoftd({ delayScale: 0 })): ScriptedChannel {
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  return loftd.sessions as ScriptedChannel
}

function taskIn(scope: HTMLElement, pattern: RegExp): HTMLElement {
  const [first] = within(scope)
    .queryAllByRole("button", { name: pattern })
    .filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
  if (!first) throw new Error(`No task row matched ${String(pattern)}`)
  return first
}

async function openTask(pattern: RegExp): Promise<HTMLElement> {
  const [first] = (
    await screen.findAllByRole("button", { name: pattern })
  ).filter((element) => !(element.getAttribute("aria-label") ?? "").startsWith("Task actions for "))
  if (!first) throw new Error(`No task row matched ${String(pattern)}`)
  first.click()
  return first
}

function composer(agent = "Loft") {
  return screen.getByRole("textbox", { name: `Message ${agent}` }) as HTMLTextAreaElement
}

async function ask(text: string) {
  const box = composer()
  fireEvent.input(box, { target: { value: text } })
  await waitFor(() => expect(box.value).toBe(text))
  screen.getByRole("button", { name: "Send" }).click()
}

function outcomeLine(): string | null {
  return document.querySelector("[data-outcome]")?.textContent ?? null
}

test("a turn whose connection drops says the outcome is unknown and keeps saying so after reconnecting", async () => {
  const channel = renderApp()
  await openTask(/Q3 sales summary/)
  await ask("Keep working on the long job")

  const working = await screen.findByRole("region", { name: "Working" })
  expect(within(working).getByText(/^Working · /)).toBeTruthy()
  expect(taskIn(working, /Q3 sales summary/)).toBeTruthy()

  channel.setPhase("reconnecting")
  const needsYou = await screen.findByRole("region", { name: "Needs you" })
  const row = taskIn(needsYou, /Q3 sales summary/)
  expect(within(row).getByText("Lost the workspace connection mid-turn.")).toBeTruthy()
  expect(outcomeLine()).toBe("Lost the workspace connection mid-turn.")
  expect(screen.queryByText("Couldn't finish")).toBeNull()

  channel.setPhase("live")
  await waitFor(() => expect(outcomeLine()).toBe("Reconnected. It's safe to ask the agent what happened."))
  expect(within(taskIn(needsYou, /Q3 sales summary/)).getByText("Reconnected. It's safe to ask the agent what happened.")).toBeTruthy()
  expect(screen.queryByText("Couldn't finish")).toBeNull()

  channel.send({ type: "cancel", id: "s-sales" })
  await waitFor(() => expect(outcomeLine()).toBeNull())
})

test("a limit line names only the window and the reset the agent sent", () => {
  expect(limitOf(undefined, "429 Too Many Requests")).toEqual({ line: "Usage limit reached." })
  expect(limitOf(undefined, "429 rate limit reached")?.line).toBe("Usage limit reached.")
  expect(limitOf(undefined, "Weekly limit reached · resets Monday 09:00")?.line).toBe("Weekly limit reached · resets Monday 09:00")
  expect(limitOf(undefined, "usage limit reached, resets at 14:00")?.line).toBe("Usage limit reached · resets at 14:00")
  expect(limitOf(undefined, "5-hour limit reached. Try again at 18:30")?.line).toBe("5-hour limit reached · resets at 18:30")
  expect(limitOf("rate_limit", undefined)?.line).toBe("Usage limit reached.")
  expect(limitOf(undefined, "loftbox_budget exceeded, rate limit resets at 14:00")).toBeNull()
  expect(limitOf("end_turn", "The agent couldn't finish this turn.")).toBeNull()
})

test("a provider limit reads as a wait that names the window and the reset, with Try again", async () => {
  renderApp()
  await openTask(/Q3 sales summary/)
  await ask("Check my weekly limit")

  const needsYou = await screen.findByRole("region", { name: "Needs you" })
  const row = taskIn(needsYou, /Q3 sales summary/)
  expect(within(row).getByText("Weekly limit reached · resets Monday 09:00")).toBeTruthy()
  expect(screen.getAllByText("Weekly limit reached · resets Monday 09:00")).toHaveLength(2)
  expect(screen.queryByText("Couldn't finish")).toBeNull()
  expect(screen.queryByRole("region", { name: "Working" })).toBeNull()
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull()

  await ask("Check the limit again")
  await waitFor(() => expect(screen.getAllByText("Usage limit reached.")).toHaveLength(2))
  expect(screen.queryByText("Couldn't finish")).toBeNull()
})
