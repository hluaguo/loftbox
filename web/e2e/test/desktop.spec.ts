import { test, expect, openWorkspace } from "./fixtures.ts"
import { expectReply, sendPrompt } from "./workspace-helpers.ts"

test("noVNC connects to a real desktop WebSocket through loftd", async ({ page, fixture }) => {
  await page.goto(fixture.url + "/desktop/")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.locator("canvas")).toBeVisible()
})

test("only one desktop viewer holds control and another can take control after release", async ({ page, context, fixture }) => {
  await page.goto(fixture.url + "/desktop/?control=1")
  await expect(page.getByText("You're in control of this desktop")).toBeVisible()
  const second = await context.newPage()
  await second.goto(fixture.url + "/desktop/?control=1")
  await expect(second.getByText("Someone else is controlling this desktop")).toBeVisible()
  await page.goto(fixture.url + "/desktop/")
  await expect(page.getByText("Connected", { exact: true })).toBeVisible()
  await second.reload()
  await expect(second.getByText("You're in control of this desktop")).toBeVisible()
  await second.close()
})

test("the embedded viewer connects under the real CSP, takes control and hands it back", async ({ page, fixture }) => {
  await openWorkspace(page, fixture)
  await sendPrompt(page, "Review desktop")
  await expectReply(page, "Review desktop")
  await page.getByRole("button", { name: "Show desktop and files" }).click()
  const viewer = page.frameLocator('iframe[title="Workspace desktop"]')
  await expect(viewer.getByText("Connected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Take control" }).click()
  await expect(viewer.getByText("You're in control of this desktop")).toBeVisible()
  await expect(page.getByRole("region", { name: "Desktop control" })).toBeVisible()
  await expect(page.getByText("You're in control. Loft can look but won't click or type.")).toBeVisible()
  await page.getByRole("button", { name: "Hand back to Loft" }).click()
  await expect(viewer.getByText("Connected", { exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Desktop control" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Take control" })).toBeVisible()
})

test("desktop wake failure offers Retry and successful retry obtains control", async ({ page, fixture }) => {
  await page.route("**/desktop/wake", (route) => route.fulfill({ status: 503, json: { error: "synthetic desktop wake failure" } }), { times: 1 })
  await openWorkspace(page, fixture)
  await page.getByRole("button", { name: "Show desktop and files" }).click()
  await page.getByRole("button", { name: "Take control" }).click()
  await expect(page.getByText("Couldn't start the desktop.")).toBeVisible()
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  const viewer = page.frameLocator('iframe[title="Workspace desktop"]')
  await expect(viewer.getByText("You're in control of this desktop")).toBeVisible()
})
