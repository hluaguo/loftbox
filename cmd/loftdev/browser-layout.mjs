import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve as pathResolve, join } from "node:path"
import { watch } from "node:fs"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

const require = createRequire(pathResolve("package.json"))
const { createServer } = await import(pathToFileURL(require.resolve("vite")).href)

const mount = pathResolve("src/__browser_layout.tsx")
const fixture = `import { render } from "@solidjs/web"
import { App } from "./app.tsx"
import { LoftdContext } from "./loftd-context.ts"
import { createTestLoftd } from "../test/fixtures/test-loftd.ts"
import "./styles.css"
const loftd = createTestLoftd({delayScale: 0})
window.layoutFixture = loftd
Reflect.set(globalThis, "__UI_SDK_STRICT__", true)
render(() => <LoftdContext value={loftd}><App /></LoftdContext>, document.getElementById("app"))`
const plugin = {
  name: "workspace-browser-layout",
  enforce: "pre",
  resolveId(id) { if (id.endsWith("/__browser_layout.tsx")) return mount },
  load(id) { if (id === mount) return fixture },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith("/desktop/")) { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><title>Fixture desktop</title>"); return }
      if (req.url !== "/__browser_layout") return next()
      res.setHeader("Content-Type", "text/html")
      res.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Workspace layout test</title></head><body><div id="app"></div><script type="module" src="/src/__browser_layout.tsx"></script></body></html>')
    })
  },
}

function browserPort(browser, directory) {
  return new Promise((resolve, reject) => {
    const path = join(directory, "DevToolsActivePort")
    const finish = (port) => { clearTimeout(timeout); watcher.close(); resolve(port) }
    const fail = (error) => { clearTimeout(timeout); watcher.close(); reject(error) }
    const read = async () => {
      try {
        const port = (await readFile(path, "utf8")).split("\n")[0]
        if (port) finish(port)
      } catch (error) {
        if (error.code !== "ENOENT") fail(error)
      }
    }
    const watcher = watch(directory, (_event, filename) => { if (filename === "DevToolsActivePort") void read() })
    const timeout = setTimeout(() => fail(new Error("Chromium did not expose its local debugging port")), 15000)
    browser.once("error", fail)
    browser.once("exit", (code) => fail(new Error("Chromium exited with " + code)))
    void read()
  })
}

const button = (name) => `document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(name)}) + ']')`
const textButton = (name) => `[...document.querySelectorAll('button')].find(e => e.textContent.trim().startsWith(${JSON.stringify(name)}))`

const profile = await mkdtemp(join(tmpdir(), "loftbox-browser-"))
const server = await createServer({ plugins: [plugin], server: { host: "127.0.0.1", port: 0, strictPort: false } })
let chrome
let socket
try {
  await server.listen()
  const address = server.httpServer.address()
  assert.equal(typeof address, "object")
  chrome = spawn(process.env.LOFTBOX_CHROMIUM ?? "chromium", [
    "--headless=new", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: "ignore" })
  const port = await browserPort(chrome, profile)
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()
  const target = targets.find((entry) => entry.type === "page")
  assert.ok(target?.webSocketDebuggerUrl)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }) })
  let sequence = 0
  const replies = new Map()
  const events = new Map()
  socket.addEventListener("message", (event) => {
    const reply = JSON.parse(event.data)
    const listener = events.get(reply.method)
    if (listener) { events.delete(reply.method); listener(reply.params) }
    const pending = replies.get(reply.id)
    if (pending) {
      replies.delete(reply.id)
      clearTimeout(pending.timeout)
      if (reply.error) pending.reject(new Error(reply.error.message))
      else pending.resolve(reply.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => { replies.delete(id); reject(new Error("Timed out: " + method)) }, 15000)
    replies.set(id, { resolve, reject, timeout })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (reply.exceptionDetails) throw new Error(expression + ": " + (reply.result.description ?? reply.exceptionDetails.text))
    return reply.result.value
  }
  const viewport = async (width) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
    await delay(300)
  }
  const find = (expression) => evaluate(`new Promise((resolve,reject) => {
    const observer = new MutationObserver(check)
    const timeout = setTimeout(() => { observer.disconnect(); reject(new Error("Timed out waiting for a control")) }, 12000)
    function check() { if (${expression}) { clearTimeout(timeout); observer.disconnect(); resolve(true) } }
    observer.observe(document, {subtree:true, childList:true, characterData:true, attributes:true})
    check()
  })`)
  const click = async (expression) => {
    await find("Boolean(" + expression + ")")
    const r = await evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.x+r.width/2, y: r.y+r.height/2 } })()`)
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 })
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 })
  }
  const textInput = `document.querySelector('textarea[aria-label^="Message"]')`
  await viewport(1440)
  await send("Page.enable")
  const loaded = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Workspace page did not load")), 12000)
    events.set("Page.loadEventFired", (value) => { clearTimeout(timeout); resolve(value) })
  })
  await send("Page.navigate", { url: "http://127.0.0.1:" + address.port + "/__browser_layout" })
  await loaded
  await find("Boolean(" + textButton("Q3 sales summary") + ")")
  await delay(300)
  assert.equal(await evaluate("document.getAnimations().filter(a => a.effect.getTiming().iterations === Infinity).length"), 0)
  await click(textButton("Q3 sales summary"))
  await find(`document.body.textContent.includes("Here's the Q3 picture:")`)
  await click(button("Show desktop and files"))
  await delay(300)
  await click(`[...document.querySelectorAll('[role=tab]')].find(e => e.textContent.trim() === "Files")`)
  await find("Boolean(" + button("Open sales-q3.csv") + ")")
  await evaluate(button("Open sales-q3.csv") + ".focus(); window.focusedFile = document.activeElement")
  await evaluate("window.layoutFixture.files.put('new-report.txt', 'Synthetic report')")
  await find("Boolean(" + button("Open new-report.txt") + ")")
  assert.equal(await evaluate("document.activeElement === window.focusedFile && window.focusedFile.isConnected"), true)

  for (const width of [1440, 1280, 1100, 1024]) {
    await viewport(width)
    const dimensions = await evaluate(`(() => {
      const toolbar = document.querySelector('[data-composer=toolbar]')
      const buttons = [...toolbar.querySelectorAll('button')].filter(e => ['Attach files', 'Skills and apps', 'Send'].includes(e.getAttribute('aria-label')))
      return { widths: buttons.map(e => e.getBoundingClientRect().width), overflow: toolbar.scrollWidth > toolbar.clientWidth+1, pageOverflow: document.documentElement.scrollWidth > innerWidth }
    })()`)
    assert.equal(dimensions.widths.length, 3)
    assert.ok(dimensions.widths.every(targetWidth => targetWidth >= 28), JSON.stringify(dimensions))
    assert.equal(dimensions.overflow, false)
    assert.equal(dimensions.pageOverflow, false)
  }

  await evaluate(textInput + ".focus()")
  const approval = "document.querySelector('[data-composer=mode]').innerText"
  const before = await evaluate(approval)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 })
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 })
  assert.equal(await evaluate(approval), before)
  assert.notEqual(await evaluate("document.activeElement.getAttribute('aria-label')"), "Message Loft")

  await viewport(1440)
  const handle = await evaluate("(() => { const r = document.querySelector('[data-slot=resizable-handle]').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()")
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...handle, button: "left", clickCount: 1 })
  for (let i = 1; i <= 12; i++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handle.x+(1148-handle.x)*i/12, y: handle.y, buttons: 1 })
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1148, y: handle.y, button: "left", clickCount: 1 })
  await delay(300)
  const pane = await evaluate(`(() => { const side=document.querySelector('[data-panel=side]'); const close=side.querySelector('[aria-label="Close panel"]'); const r=close.getBoundingClientRect(); return {width:side.getBoundingClientRect().width,reachable:close.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))} })()`)
  assert.ok(pane.width >= 319)
  assert.equal(pane.reachable, true)
  await click(button("Hide desktop and files"))
  await delay(300)
  await click(textButton("New task"))
  await find(`Boolean(document.querySelector('textarea[aria-label^="Message"]'))`)
  await evaluate(textInput + ".focus()")
  await send("Input.insertText", { text: "Summarize Q3 performance" })
  await find(`Boolean(document.querySelector('button[aria-label="Send"]:not([aria-disabled="true"])'))`)
  await click(button("Send"))
  await find(`Boolean(document.querySelector('section[aria-label="Approval needed"]'))`)
  await click(button("Show desktop and files"))
  await viewport(1024)
  await evaluate(textInput + ".focus()")
  await send("Input.insertText", { text: "Focus on sales" })
  await find("Boolean(" + button("Queue message") + ")")
  await delay(300)
  const running = await evaluate(`(() => {
    const toolbar = document.querySelector('[data-composer=toolbar]')
    const controls = [...toolbar.querySelectorAll('button')].filter(e => ['Stop','Queue message'].includes(e.getAttribute('aria-label')))
    return controls.map(e => { const r=e.getBoundingClientRect(); return {width:r.width,height:r.height,reachable:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))} })
  })()`)
  assert.equal(running.length, 2)
  assert.ok(running.every(control => control.width >= 32 && control.height >= 32 && control.reachable), JSON.stringify(running))
  await find("Boolean(" + button("More approval options") + ")")
  process.stdout.write("Workspace Chromium layout, focus and motion checks passed\n")
} finally {
  socket?.close()
  if (chrome?.pid && chrome.exitCode === null) {
    chrome.kill()
    await new Promise((resolve) => chrome.once("exit", resolve))
  }
  await server.close()
  await rm(profile, { recursive: true, force: true })
}
