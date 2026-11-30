import { createAgent } from "@ui-sdk/solid/agent"
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { createRoutinesApi, type Routine } from "@loftbox/shared/api"
import { Routines } from "../src/views/routines.tsx"

test("routine creation is explicit and preparing work never marks the reminder handled", async () => {
  let rows: Routine[] = []
  const messages: string[] = []
  const api = createRoutinesApi({ fetch: async (_url, init) => {
    if (init?.method === "POST") {
      const input = JSON.parse(String(init.body)) as Routine
      rows = [{ ...input, id: "routine-1", next: input.start }]
    }
    return new Response(JSON.stringify(rows), { status: 200 })
  } })
  render(() => <Routines api={api} onPrepare={(instruction) => messages.push(instruction)} />)
  await screen.findByRole("heading", { name: "No routines yet" })
  fireEvent.click(screen.getByRole("button", { name: "New routine" }))
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Save routine" })).disabled).toBe(true)
  const labels = createAgent().snapshot().map((entry) => entry.label)
  expect(labels).toContain("Routine name")
  expect(labels).toContain("Instructions")
  fireEvent.input(screen.getByRole("textbox", { name: "Routine name" }), { target: { value: "Weekly review" } })
  fireEvent.input(screen.getByRole("textbox", { name: "Instructions" }), { target: { value: "Review the sales file" } })
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save routine" }).disabled).toBe(false))
  fireEvent.click(screen.getByRole("button", { name: "Save routine" }))
  await screen.findByRole("heading", { name: "Weekly review" })
  expect(messages).toEqual([])
  fireEvent.click(screen.getByRole("button", { name: "Prepare task" }))
  await waitFor(() => expect(messages).toEqual(["Review the sales file"]))
  expect(rows[0]?.lastHandled).toBeUndefined()
})

test("editing reveals the name and cancellation restores the management trigger", async () => {
  const routine: Routine = { id: "review", name: "Weekly review", instruction: "Review notes", cadence: "weekly", zone: "UTC", start: "2026-11-01T00:00:00Z", paused: false }
  const api = createRoutinesApi({ fetch: async () => new Response(JSON.stringify([routine]), { status: 200 }) })
  render(() => <Routines api={api} onPrepare={() => undefined} />)
  const manage = await screen.findByRole("button", { name: "Manage Weekly review" })
  manage.focus()
  fireEvent.click(manage)
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
  const name = await screen.findByRole("textbox", { name: "Routine name" })
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect((name as HTMLInputElement).value).toBe("Weekly review")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(document.activeElement).toBe(manage))
})
