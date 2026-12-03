import type { AcpChannel, ConnectionPhase, ServerMessage } from "./protocol.ts"

export type AcpSocketTransport = (url: string) => WebSocket

const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 30_000
const HEALTHY_MS = 30_000

const browserTransport: AcpSocketTransport = (url) => new WebSocket(url)

function isMessage(value: unknown): value is ServerMessage {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && value.type !== "replay.batch"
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
      if (typeof event.data !== "string") return
      let frame: unknown
      try {
        frame = JSON.parse(event.data)
      } catch {
        return
      }
      if (isMessage(frame)) {
        for (const listener of listeners) listener(frame)
      } else if (typeof frame === "object" && frame !== null && "type" in frame && frame.type === "replay.batch" && "events" in frame && Array.isArray(frame.events)) {
        for (const event of frame.events) {
          if (isMessage(event) && "replay" in event && event.replay === true) {
            for (const listener of listeners) listener(event)
          }
        }
      }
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
        socket.send(JSON.stringify(message.type === "session.attach" ? { ...message, batchReplay: true } : message))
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
