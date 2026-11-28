import type { AcpChannel, ClientMessage, ServerMessage } from "./protocol.ts"

export function connectAcpSocket(url: string): AcpChannel {
  const listeners = new Set<(message: ServerMessage) => void>()
  const outbox: ClientMessage[] = []
  const socket = new WebSocket(url)
  socket.addEventListener("open", () => {
    for (const message of outbox.splice(0)) socket.send(JSON.stringify(message))
  })
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as ServerMessage
    for (const listener of listeners) listener(message)
  })
  return {
    send(message) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
      else outbox.push(message)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      socket.close()
    },
  }
}

export function workspaceSocketUrl(path: string): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:"
  return `${scheme}//${location.host}${path}`
}
