import type { Account, Loftd, StatusApi } from "@loftbox/shared/api"
import { fireEvent, render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

const ada: Account = {
  tenant: "t_aaaaaaaaaaaaaaaa",
  email: "ada@corp.test",
  name: "Ada Lovelace",
  portal: "http://portal.loft.test",
  slot: 0,
}

function statusWith(account?: Account): StatusApi {
  const base = createTestLoftd().status
  return {
    get: async () => ({ ...(await base.get()), account }),
  }
}

async function renderSettings(account?: Account) {
  const loftd: Loftd = { ...createTestLoftd({ delayScale: 0 }), status: statusWith(account) }
  render(() => (
    <LoftdContext value={loftd}>
      <App />
    </LoftdContext>
  ))
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }))
  await screen.findByRole("heading", { name: "Settings" })
}

test("settings names the signed-in account and offers sign out", async () => {
  await renderSettings(ada)
  const section = await screen.findByRole("region", { name: "Account" })
  expect(section.textContent).toContain("Ada Lovelace")
  expect(section.textContent).toContain("ada@corp.test")
  expect(screen.getByRole("button", { name: "Sign out" }).closest("form")?.getAttribute("action")).toBe("/_loftbox/logout")
})

test("sign out is a post, because a link would be a sign-out any page could trigger", async () => {
  await renderSettings(ada)
  const form = screen.getByRole("button", { name: "Sign out" }).closest("form")
  expect(form?.getAttribute("method")).toBe("post")
})

test("sign out keeps its form connected so the browser can submit the logout POST", async () => {
  await renderSettings(ada)
  const form = screen.getByRole("button", { name: "Sign out" }).closest("form")!
  expect(fireEvent.submit(form)).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(form.isConnected).toBe(true)
})

test("an older guest without an account renders settings without an empty account section", async () => {
  await renderSettings(undefined)
  expect(screen.queryByRole("region", { name: "Account" })).toBeNull()
  expect(screen.getByRole("region", { name: "Agent accounts" })).toBeTruthy()
})
