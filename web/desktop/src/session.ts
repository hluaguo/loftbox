import type { StatusApi } from "@loftbox/shared/api"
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
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
}

export type ViewerSession = {
  readonly phase: () => Phase
  readonly takenOver: () => boolean
  readonly attach: (target: HTMLElement) => void
  readonly reconnect: () => void
  readonly dispose: () => void
}

const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 30_000

export function createViewerSession(options: ViewerSessionOptions): ViewerSession {
  const [phase, setPhase] = createSignal<Phase>("connecting")
  const [takenOver, setTakenOver] = createSignal(false)
  const base = options.retryBaseMs ?? RETRY_BASE_MS
  const max = options.retryMaxMs ?? RETRY_MAX_MS
  let target: HTMLElement | undefined
  let client: RemoteFrameBuffer | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let disposed = false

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

  const free = async (): Promise<boolean | null> => {
    try {
      const status = await options.status.get()
      return !status.desktop.control
    } catch {
      return null
    }
  }

  const open = (control: boolean, el: HTMLElement) => {
    const next = options.rfb(el, options.socketUrl(control))
    next.viewOnly = !control
    client = next
    next.addEventListener("connect", () => {
      if (client !== next) return
      failures = 0
      setPhase("connected")
    })
    next.addEventListener("disconnect", () => {
      if (client !== next) return
      client = undefined
      setPhase("lost")
      schedule()
    })
  }

  const attempt = async (announce: boolean) => {
    const el = target
    if (el === undefined || disposed) return
    if (announce) setPhase("connecting")
    if (!options.control) {
      setTakenOver(false)
      open(false, el)
      return
    }
    const available = await free()
    if (disposed || target !== el) return
    if (available === null) {
      schedule()
      return
    }
    setTakenOver(!available)
    open(available, el)
  }

  const connect = (announce: boolean) => {
    cancel()
    if (disposed || target === undefined) return
    void attempt(announce)
  }

  const schedule = () => {
    cancel()
    const wait = Math.min(base * 2 ** failures, max)
    failures += 1
    timer = setTimeout(() => connect(false), wait)
  }

  return {
    phase,
    takenOver,
    attach: (el) => {
      target = el
      connect(true)
    },
    reconnect: () => {
      failures = 0
      release()
      connect(true)
    },
    dispose: () => {
      disposed = true
      cancel()
      release()
    },
  }
}
