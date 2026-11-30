import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const marker = "LOFTBOX_BROWSER_FIXTURE "

export type Fixture = {
  url: string
  workspaceUrl?: string
  idpUrl?: string
}

type Exit = { code: number | null; signal: NodeJS.Signals | null }

function childExit(child: ChildProcessWithoutNullStreams): Promise<Exit> {
  return new Promise((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }))
  })
}

function childReady(child: ChildProcessWithoutNullStreams, logs: string[]): Promise<Fixture> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout })
    lines.on("line", (line) => {
      if (line.startsWith(marker)) {
        try {
          resolve(JSON.parse(line.slice(marker.length)) as Fixture)
        } catch (error) {
          reject(error)
        }
      } else {
        logs.push(line)
      }
    })
    child.stderr.on("data", (chunk: Buffer) => logs.push(chunk.toString()))
    child.once("error", reject)
    child.once("close", (code, signal) => reject(new Error(`Fixture stopped before it was ready (${code ?? signal})\n${logs.join("\n")}`)))
  })
}

async function stopChild(child: ChildProcessWithoutNullStreams, exit: Promise<Exit>) {
  child.stdin.end()
  const deadline = setTimeout(() => child.kill("SIGKILL"), 5_000)
  try {
    return await exit
  } finally {
    clearTimeout(deadline)
  }
}

async function runInContext(context: BrowserContext, fixture: Fixture, run: (context: BrowserContext) => Promise<void>) {
  const errors: string[] = []
  const unexpectedOrigins: string[] = []
  const origins = [fixture.url, fixture.workspaceUrl, fixture.idpUrl].filter(Boolean)
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)))
  await context.addInitScript(() => Reflect.set(globalThis, "__UI_SDK_STRICT__", true))
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url())
    if (origins.includes(url.origin)) {
      await route.continue()
    } else {
      unexpectedOrigins.push(url.origin)
      await route.abort()
    }
  })
  try {
    await run(context)
  } finally {
    await context.close()
    expect(errors, "Uncaught browser errors").toEqual([])
    expect(unexpectedOrigins, "Unexpected external HTTP requests").toEqual([])
  }
}

export const test = base.extend<{ fixture: Fixture }>({
  fixture: [async ({ browserName }, use, testInfo) => {
    const stack = ["portal", "admin"].includes(testInfo.project.name) ? "portal" : "guest"
    const dir = await mkdtemp(join(tmpdir(), `loftbox-${browserName}-`))
    const logs: string[] = []
    const child = spawn(join(root, ".lab", "e2e", "fixtures", stack), ["-test.run=^TestBrowserFixture$", "-test.timeout=2m"], {
      cwd: dir,
      env: { PATH: process.env.PATH, LANG: "C.UTF-8", HOME: dir, TMPDIR: dir, LOFTBOX_E2E_ROOT: root },
      stdio: ["pipe", "pipe", "pipe"],
    })
    child.stdin.on("error", (error) => logs.push(error.message))
    const exit = childExit(child)
    try {
      const fixture = await childReady(child, logs)
      await use(fixture)
    } finally {
      try {
        const result = await stopChild(child, exit)
        if (result.code !== 0 || testInfo.status !== testInfo.expectedStatus) {
          await testInfo.attach("fixture.log", { body: logs.join("\n"), contentType: "text/plain" })
        }
        expect(result, logs.join("\n")).toEqual({ code: 0, signal: null })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }, { timeout: 30_000 }],

  context: ({ context, fixture }, use) => runInContext(context, fixture, use),
})

export { expect }

export const knownDefect = { timeout: 2_000 }

export function workspaceURL(fixture: Fixture) {
  if (fixture.workspaceUrl === undefined) throw new Error("Expected a portal fixture with a workspace origin")
  return fixture.workspaceUrl
}

export async function signIn(page: Page, fixture: Fixture, account: "Alice" | "Bob" | "Carol" | "Outsider") {
  await page.goto(fixture.url)
  await page.getByRole("link", { name: "Corp", exact: true }).click()
  await page.getByRole("button", { name: account, exact: true }).click()
}

export async function openAdmin(page: Page, fixture: Fixture) {
  await signIn(page, fixture, "Alice")
  await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  await page.goto(fixture.url + "/admin/")
  await expect(page.getByRole("heading", { name: "Tenants", exact: true })).toBeVisible()
}

export async function openWorkspace(page: Page, fixture: Fixture) {
  const status = page.waitForResponse((response) => response.url() === fixture.url + "/status" && response.ok())
  await page.goto(fixture.url)
  await status
  await expect(page.getByRole("textbox", { name: /Message/ })).toBeEditable()
}

export async function withAccountPage(browser: Browser, fixture: Fixture, run: (page: Page) => Promise<void>) {
  await runInContext(await browser.newContext(), fixture, async (context) => {
    await run(await context.newPage())
  })
}

export async function provisionBob(browser: Browser, fixture: Fixture) {
  await withAccountPage(browser, fixture, async (page) => {
    await signIn(page, fixture, "Bob")
    await expect(page.getByRole("heading", { name: "Workspace ready" })).toBeVisible()
  })
}
