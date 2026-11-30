import { test, expect, openAdmin, provisionBob, signIn, withAccountPage, workspaceURL } from "./fixtures.ts"

test("keyboard sign-in completes OIDC, wakes the workspace and sets origin-scoped sessions", async ({ page, context, fixture }) => {
  await page.goto(fixture.url)
  const provider = page.getByRole("link", { name: "Corp", exact: true })
  await expect(provider).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(provider).toBeFocused()
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Alice", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  await expect(page).toHaveURL(workspaceURL(fixture) + "/")
  const portalCookies = await context.cookies(fixture.url)
  const workspaceCookies = await context.cookies(workspaceURL(fixture))
  expect(portalCookies.map((cookie) => cookie.name)).toContain("loftbox_session")
  expect(portalCookies.map((cookie) => cookie.name)).not.toContain("loftbox_ws")
  expect(workspaceCookies.map((cookie) => cookie.name)).toContain("loftbox_ws")
  expect(workspaceCookies.map((cookie) => cookie.name)).not.toContain("loftbox_session")
  await page.reload()
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
})

test("signing out of the workspace ends both sessions", async ({ page, context, fixture }) => {
  await signIn(page, fixture, "Alice")
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByText("You're signed out.")).toBeVisible()
  expect((await context.request.get(fixture.url + "/api/me")).status()).toBe(401)
  await page.goto(workspaceURL(fixture))
  await expect(page.getByRole("heading", { name: "Choose a test account" })).toBeVisible()
})

test("an ordinary user can open their workspace but not the admin console", async ({ page, context, fixture }) => {
  await page.goto(workspaceURL(fixture))
  await page.getByRole("button", { name: "Bob", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  await page.goto(fixture.url + "/admin/")
  await expect(page.getByText("This page is for workspace admins.")).toBeVisible()
  expect((await context.request.get(fixture.url + "/api/admin/tenants")).status()).toBe(403)
  await page.getByRole("button", { name: "Open your workspace" }).click()
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
})

test("an unadmitted identity is returned to the sign-in screen", async ({ page, context, fixture }) => {
  await signIn(page, fixture, "Outsider")
  await expect(page.getByText("Your account isn't allowed to use this workspace.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Corp", exact: true })).toBeVisible()
  expect((await context.request.get(fixture.url + "/api/me")).status()).toBe(401)
  expect((await context.cookies(workspaceURL(fixture))).map((cookie) => cookie.name)).not.toContain("loftbox_ws")
})

test("a queued workspace starts after an occupied slot is stopped", async ({ page, browser, fixture }) => {
  await provisionBob(browser, fixture)
  await openAdmin(page, fixture)
  await withAccountPage(browser, fixture, async (carol) => {
    await signIn(carol, fixture, "Carol")
    await expect(carol.getByText("Waiting for an available workspace slot.")).toBeVisible()
    await expect(carol.getByText("Position 1 in the queue")).toBeVisible()
    await page.getByRole("button", { name: "Open Bob", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Bob" })
    await sheet.getByRole("button", { name: "Stop", exact: true }).click()
    await expect(sheet.getByText("Stopped", { exact: true })).toBeVisible()
    await expect(carol.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  })
})

test("an expired wake page offers a new sign-in", async ({ page, fixture }) => {
  await page.goto(fixture.url + "/wake")
  await expect(page.getByText("Your sign-in has expired.")).toBeVisible()
  await page.getByRole("button", { name: "Sign in again" }).click()
  await expect(page.getByRole("link", { name: "Corp", exact: true })).toBeVisible()
})

test("a failed wake can be retried through the real portal", async ({ page, fixture }) => {
  await page.route("**/api/wake", (route) => route.fulfill({ status: 202, json: { state: "failed", reason: "Synthetic boot failure" } }), { times: 1 })
  await signIn(page, fixture, "Alice")
  await expect(page.getByText("Your workspace didn't start.")).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
})

test("an unavailable configured sign-in provider has a readable recovery state", async ({ page, fixture }) => {
  await page.goto(fixture.url + "/login?provider=does-not-exist")
  await expect(page.getByText("The sign-in provider didn't answer.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Corp", exact: true })).toBeVisible()
})
