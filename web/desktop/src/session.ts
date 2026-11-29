import type { DesktopControlPhase, StatusApi } from "@loftbox/shared/api"
import { createSignal } from "solid-js"

export type Phase = "connecting" | "connected" | "lost"

export type RemoteFrameBuffer = {
  viewOnly: boolean
  addEventListener(type: "connect" | "disconnect", listener: (event: Event) => void): void
  disconnect(): void
}

export type RfbFactory = (target: HTMLElement, url: string) => RemoteFrameBuffer

export type ViewerSessionOptions = {
  readonly control: boolean
  readonly rfb: RfbFactory
  readonly status: StatusApi
  readonly socketUrl: (control: boolean) => string
  readonly report?: (phase: DesktopControlPhase) => void
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
}

export type ViewerSession = {
  readonly phase: () => Phase
  readonly control: () => DesktopControlPhase
  readonly attach: (target: HTMLElement) => void
  readonly reconnect: () => void
  readonly dispose: () => void
}

const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 30_000

export function createViewerSession(options: ViewerSessionOptions): ViewerSession {
  const [phase, setPhase] = createSignal<Phase>("connecting")
  const [control, setControl] = createSignal<DesktopControlPhase>("watching")
  const base = options.retryBaseMs ?? RETRY_BASE_MS
  const max = options.retryMaxMs ?? RETRY_MAX_MS
  let target: HTMLElement | undefined
  let client: RemoteFrameBuffer | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reported: DesktopControlPhase | undefined
  let failures = 0
  let disposed = false
  let generation = 0

  const cancel = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  const release = () => {
    const current = client
    client = undefined
    current?.disconnect()
  }

  const publish = (next: DesktopControlPhase) => {
    setControl(next)
    if (next === reported) return
    reported = next
    options.report?.(next)
  }

  const free = async (): Promise<boolean | null> => {
    try {
      const status = await options.status.get()
      return !status.desktop.control
    } catch {
      return null
    }
  }

  const open = (granted: boolean, holds: DesktopControlPhase, el: HTMLElement) => {
    let next: RemoteFrameBuffer
    try {
      next = options.rfb(el, options.socketUrl(granted))
    } catch {
      setPhase("lost")
      publish("watching")
      schedule()
      return
    }
    next.viewOnly = !granted
    client = next
    next.addEventListener("connect", () => {
      if (client !== next) return
      failures = 0
      setPhase("connected")
      publish(holds)
    })
    next.addEventListener("disconnect", () => {
      if (client !== next) return
      client = undefined
      setPhase("lost")
      publish("watching")
      schedule()
    })
  }

  const attempt = async (announcing: boolean, token: number) => {
    const el = target
    if (el === undefined || disposed) return
    if (announcing) setPhase("connecting")
    if (!options.control) {
      open(false, "watching", el)
      return
    }
    const available = await free()
    if (disposed || target !== el || token !== generation) return
    if (available === null) {
      setPhase("lost")
      publish("watching")
      schedule()
      return
    }
    if (!available) publish("refused")
    open(available, available ? "held" : "refused", el)
  }

  const connect = (announce: boolean) => {
    cancel()
    if (disposed || target === undefined) return
    const token = ++generation
    release()
    if (announce && reported !== undefined) publish("watching")
    void attempt(announce, token)
  }

  const schedule = () => {
    cancel()
    if (disposed || target === undefined) return
    const wait = Math.min(base * 2 ** failures, max)
    failures += 1
    timer = setTimeout(() => connect(false), wait)
  }

  return {
    phase,
    control,
    attach: (el) => {
      target = el
      connect(true)
    },
    reconnect: () => {
      failures = 0
      connect(true)
    },
    dispose: () => {
      disposed = true
      generation += 1
      cancel()
      release()
    },
  }
}
