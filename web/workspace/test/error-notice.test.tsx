import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { render, screen, waitFor } from "@solidjs/testing-library"
import { expect, test } from "vitest"

test("renders neutral alert card with collapsed technical details by default", async () => {
  render(() => <ErrorNotice message="Could not reach the model gateway" details="502 Bad Gateway" />)
  const alert = screen.getByRole("alert")
  expect(alert.textContent).toContain("Could not reach the model gateway")
  expect(screen.queryByText("502 Bad Gateway")).toBeNull()

  const toggle = screen.getByRole("button", { name: "Details" })
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  toggle.click()

  expect(await screen.findByText("502 Bad Gateway")).toBeTruthy()
  const hide = screen.getByRole("button", { name: "Hide details" })
  expect(hide.getAttribute("aria-expanded")).toBe("true")
  hide.click()

  await waitFor(() => expect(screen.queryByText("502 Bad Gateway")).toBeNull())
  expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-expanded")).toBe("false")
})
