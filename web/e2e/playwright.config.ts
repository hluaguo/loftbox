import { defineConfig } from "@playwright/test"
import { fileURLToPath } from "node:url"

const artifacts = fileURLToPath(new URL("../../.lab/e2e/", import.meta.url))
const executablePath = process.env.LOFTBOX_CHROMIUM

export default defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.ts",
  outputDir: artifacts + "results",
  reporter: [["list"], ["html", { outputFolder: artifacts + "report", open: "never" }]],
  timeout: 30_000,
  expect: { timeout: 8_000 },
  workers: Number(process.env.LOFTDEV_E2E_WORKERS ?? 1),
  retries: 0,
  forbidOnly: true,
  use: {
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 8_000,
    navigationTimeout: 15_000,
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "portal", testMatch: "portal.spec.ts" },
    { name: "admin", testMatch: "admin.spec.ts" },
    { name: "workspace", testMatch: "workspace*.spec.ts" },
    { name: "desktop", testMatch: "desktop.spec.ts" },
  ],
})
