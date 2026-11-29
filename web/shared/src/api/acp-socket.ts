import type { AcpChannel, ConnectionPhase, ServerMessage } from "./protocol.ts"

export type AcpSocketTransport = (url: string) => WebSocket

const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 30_000
const HEALTHY_MS = 30_000

const browserTransport: AcpSocketTransport = (url) => new WebSocket(url)

function parseServerMessage(data: unknown): ServerMessage | null {
  if (typeof data !== "string") return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null) return null
  if (!("type" in parsed) || typeof parsed.type !== "string") return null
  return parsed as ServerMessage
}

function isConnected(socket: WebSocket | null): boolean {
  return socket !== null && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine
}

export function connectAcpSocket(url: string, transport: AcpSocketTransport = browserTransport): AcpChannel {
  const listeners = new Set<(message: ServerMessage) => void>()
  const phaseListeners = new Set<(phase: ConnectionPhase) => void>()
  let socket: WebSocket | null = null
  let phase: ConnectionPhase = "connecting"
  let closed = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let healthTimer: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  const publish = (next: ConnectionPhase) => {
    if (phase === next) return
    phase = next
    for (const listener of phaseListeners) listener(next)
  }

  const clearRetry = () => {
    if (retryTimer === undefined) return
    clearTimeout(retryTimer)
    retryTimer = undefined
  }

  const clearHealth = () => {
    if (healthTimer === undefined) return
    clearTimeout(healthTimer)
    healthTimer = undefined
  }

  const retryDelay = () => {
    const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failures)
    return Math.round(ceiling / 2 + (Math.random() * ceiling) / 2)
  }

  const scheduleRetry = () => {
    if (closed || retryTimer !== undefined) return
    publish(isOnline() ? "reconnecting" : "offline")
    const delay = retryDelay()
    failures += 1
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      open()
    }, delay)
  }

  const open = () => {
    if (closed || isConnected(socket)) return
    clearRetry()
    const next = transport(url)
    socket = next
    next.addEventListener("open", () => {
      if (closed || socket !== next) return
      publish("live")
      clearHealth()
      healthTimer = setTimeout(() => {
        healthTimer = undefined
        failures = 0
      }, HEALTHY_MS)
    })
    next.addEventListener("message", (event) => {
      if (closed || socket !== next) return
      const message = parseServerMessage(event.data)
      if (message === null) return
      for (const listener of listeners) listener(message)
    })
    next.addEventListener("error", () => {
      if (socket !== next || closed) return
      socket = null
      clearHealth()
      next.close()
      scheduleRetry()
    })
    next.addEventListener("close", () => {
      if (socket !== next) return
      socket = null
      clearHealth()
      if (closed) return
      scheduleRetry()
    })
  }

  const reconnect = () => {
    if (closed || isConnected(socket)) return
    clearRetry()
    const previous = socket
    socket = null
    previous?.close()
    open()
  }

  const awake = () => {
    if (closed) return
    if (!isConnected(socket)) reconnect()
  }

  const onOnline = () => {
    awake()
  }

  const onVisibility = () => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return
    awake()
  }

  const watchWindow = () => {
    if (typeof window !== "undefined") window.addEventListener("online", onOnline)
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility)
  }

  const unwatchWindow = () => {
    if (typeof window !== "undefined") window.removeEventListener("online", onOnline)
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility)
  }

  open()
  watchWindow()

  return {
    send(message) {
      if (phase !== "live" || socket === null || socket.readyState !== WebSocket.OPEN) return false
      try {
        socket.send(JSON.stringify(message))
        return true
      } catch {
        return false
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close() {
      closed = true
      clearRetry()
      clearHealth()
      unwatchWindow()
      const current = socket
      socket = null
      current?.close()
      listeners.clear()
      phaseListeners.clear()
    },
    onPhase(listener) {
      phaseListeners.add(listener)
      listener(phase)
      return () => {
        phaseListeners.delete(listener)
      }
    },
    reconnect,
  }
}

export function workspaceSocketUrl(path: string): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:"
  return `${scheme}//${location.host}${path}`
}
