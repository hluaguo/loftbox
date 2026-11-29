import type { Account, Loftd, StatusApi } from "@loftbox/shared/api"
import { fireEvent, render, screen } from "@solidjs/testing-library"
import { expect, test } from "vitest"
import { App } from "../src/app.tsx"
import { LoftdContext } from "../src/loftd-context.ts"
import { createTestLoftd } from "./fixtures/test-loftd.ts"

const admin: Account = {
  tenant: "t_aaaaaaaaaaaaaaaa",
  email: "admin@corp.test",
  name: "Ada Admin",
  role: "admin",
  portal: "http://portal.loft.test",
  slot: 0,
}

const user: Account = { ...admin, email: "bob@corp.test", name: "Bob", role: "user" }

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

test("settings names the signed-in account and lets an admin open the admin pages", async () => {
  await renderSettings(admin)
  const section = await screen.findByRole("region", { name: "Account" })
  expect(section.textContent).toContain("Ada Admin")
  expect(section.textContent).toContain("admin@corp.test")
  const open = screen.getByRole("link", { name: "Open admin" })
  expect(open.getAttribute("href")).toBe("http://portal.loft.test/admin/")
})

test("a non-admin gets the account and sign out but no admin link", async () => {
  await renderSettings(user)
  await screen.findByRole("region", { name: "Account" })
  expect(screen.queryByRole("link", { name: "Open admin" })).toBeNull()
  expect(screen.getByRole("button", { name: "Sign out" }).closest("form")?.getAttribute("action")).toBe("/_loftbox/logout")
})

test("sign out is a post, because a link would be a sign-out any page could trigger", async () => {
  await renderSettings(admin)
  const form = screen.getByRole("button", { name: "Sign out" }).closest("form")
  expect(form?.getAttribute("method")).toBe("post")
})

test("an older guest without an account renders settings without an empty account section", async () => {
  await renderSettings(undefined)
  expect(screen.queryByRole("region", { name: "Account" })).toBeNull()
  expect(screen.getByRole("region", { name: "Agent accounts" })).toBeTruthy()
})
