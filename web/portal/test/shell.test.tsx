import { render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"

test("renders the portal shell", () => {
  render(() => <App />)
  expect(screen.getByRole("heading", { level: 1, name: "Loftbox portal" })).toBeTruthy()
  expect(screen.getByText("The sign-in page lands here next.")).toBeTruthy()
})
