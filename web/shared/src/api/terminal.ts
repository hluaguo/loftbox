import { workspaceSocketUrl } from "./acp-socket.ts"
import type { TerminalApi, TerminalSession } from "./protocol.ts"

export type TerminalTransport = (url: string) => WebSocket

export type TerminalApiOptions = {
  readonly transport?: TerminalTransport
  readonly url?: string
}

const DEFAULT_URL = "/terminal/ws"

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
      const ready = Promise.withResolvers<void>()

      const finish = () => {
        if (closed) return
        closed = true
        onData(decoder.decode())
        onClose?.()
      }

      socket.addEventListener("open", () => {
        if (closed) return
        opened = true
        ready.resolve()
        for (const data of queued.splice(0)) socket.send(encoder.encode(data))
        if (queuedResize !== null) {
          socket.send(JSON.stringify({ type: "resize", cols: queuedResize.cols, rows: queuedResize.rows }))
          queuedResize = null
        }
      })
      socket.addEventListener("message", (event) => {
        if (closed) return
        const bytes = bytesOf(event.data)
        if (bytes !== null) onData(decoder.decode(bytes, { stream: true }))
      })
      socket.addEventListener("close", () => {
        ready.resolve()
        finish()
      })

      const session: TerminalSession = {
        ready: ready.promise,
        write(data) {
          if (closed) return
          if (!opened) {
            queued.push(data)
            return
          }
          socket.send(encoder.encode(data))
        },
        resize(cols, rows) {
          if (closed) return
          if (!opened) {
            queuedResize = { cols, rows }
            return
          }
          socket.send(JSON.stringify({ type: "resize", cols, rows }))
        },
        close() {
          closed = true
          ready.resolve()
          socket.close()
        },
      }
      return session
    },
  }
}
