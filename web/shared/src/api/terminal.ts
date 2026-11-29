import { workspaceSocketUrl } from "./acp-socket.ts"
import type { TerminalApi, TerminalSession, TerminalClose } from "./protocol.ts"

export type TerminalTransport = (url: string) => WebSocket

export type TerminalApiOptions = {
  readonly transport?: TerminalTransport
  readonly url?: string
  readonly connectTimeoutMs?: number
}

const DEFAULT_URL = "/terminal/ws"
const CONNECT_TIMEOUT_MS = 15_000
const MAX_QUEUED_CHARS = 64 * 1024

function browserTransport(url: string): WebSocket {
  return new WebSocket(url)
}

function bytesOf(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return null
}

export function createTerminalApi(options?: TerminalApiOptions): TerminalApi {
  const transport = options?.transport ?? browserTransport
  const path = options?.url ?? DEFAULT_URL
  return {
    open(onData, onClose) {
      const socket = transport(path.startsWith("/") ? workspaceSocketUrl(path) : path)
      socket.binaryType = "arraybuffer"
      const encoder = new TextEncoder()
      const decoder = new TextDecoder()
      const queued: string[] = []
      let queuedResize: { readonly cols: number; readonly rows: number } | null = null
      let opened = false
      let closed = false
      let queuedChars = 0
      let connectTimer: ReturnType<typeof setTimeout> | undefined
      const ready = Promise.withResolvers<void>()

      const stopTimer = () => {
        clearTimeout(connectTimer)
        connectTimer = undefined
      }
      const finish = (event?: CloseEvent) => {
        if (closed) return
        closed = true
        stopTimer()
        if (!opened) ready.reject(new Error("Couldn't connect to the terminal."))
        queued.length = 0
        queuedChars = 0
        queuedResize = null
        onData(decoder.decode())
        const info: TerminalClose = { opened, code: event?.code ?? 0, reason: event?.reason ?? "" }
        onClose?.(info)
      }

      const send = (data: string | Uint8Array): boolean => {
        try {
          socket.send(data)
          return true
        } catch {
          finish()
          socket.close()
          return false
        }
      }

      socket.addEventListener("open", () => {
        if (closed) return
        stopTimer()
        opened = true
        ready.resolve()
        queuedChars = 0
        for (const data of queued.splice(0)) if (!send(encoder.encode(data))) break
        if (!closed && queuedResize !== null) {
          send(JSON.stringify({ type: "resize", cols: queuedResize.cols, rows: queuedResize.rows }))
          queuedResize = null
        }
      })
      socket.addEventListener("message", (event) => {
        if (closed) return
        const bytes = bytesOf(event.data)
        if (bytes !== null) onData(decoder.decode(bytes, { stream: true }))
      })
      socket.addEventListener("close", finish)
      socket.addEventListener("error", () => {
        if (closed) return
        finish()
        socket.close()
      })
      connectTimer = setTimeout(() => {
        if (closed || opened) return
        finish()
        socket.close()
      }, options?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS)

      const session: TerminalSession = {
        ready: ready.promise,
        write(data) {
          if (closed || socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) return false
          if (!opened) {
            if (queuedChars + data.length > MAX_QUEUED_CHARS) return false
            queued.push(data)
            queuedChars += data.length
            return true
          }
          return send(encoder.encode(data))
        },
        resize(cols, rows) {
          if (closed || socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) return
          if (!opened) {
            queuedResize = { cols, rows }
            return
          }
          send(JSON.stringify({ type: "resize", cols, rows }))
        },
        close() {
          if (closed) return
          closed = true
          stopTimer()
          if (!opened) ready.reject(new Error("Terminal connection was closed."))
          queued.length = 0
          queuedChars = 0
          queuedResize = null
          socket.close()
        },
      }
      return session
    },
  }
}
