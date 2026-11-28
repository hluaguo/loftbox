import { render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"

test("renders the admin shell", () => {
  render(() => <App />)
  expect(screen.getByRole("heading", { level: 1, name: "Loftbox admin" })).toBeTruthy()
  expect(screen.getByText("Tenants, agents, models, egress and activity land here next.")).toBeTruthy()
})
