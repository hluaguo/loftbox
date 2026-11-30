import { expect, type Page } from "@playwright/test"

export const composer = (page: Page) => page.getByRole("textbox", { name: /^Message / })

export const sidebar = (page: Page) => page.getByRole("navigation", { name: "Tasks" })

export const taskRow = (page: Page, title: string) => sidebar(page).getByRole("button", { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: |$)`) })

export async function sendPrompt(page: Page, text: string) {
  await composer(page).fill(text)
  await page.getByRole("button", { name: "Send", exact: true }).click()
}

export async function expectReply(page: Page, text: string) {
  await expect(page.getByText(`Fixture reply: ${text}`, { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0)
}

export async function openFiles(page: Page) {
  await page.getByRole("button", { name: "Show desktop and files" }).click()
  await page.getByRole("tab", { name: "Files", exact: true }).click()
  await expect(page.getByRole("button", { name: "Open notes.md", exact: true })).toBeVisible()
}

export async function chooseFiles(page: Page, label: string, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  const choosing = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: label, exact: true }).click()
  const picker = await choosing
  await picker.setFiles(files)
}
