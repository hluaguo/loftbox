import type { SignInApi } from "./protocol.ts"
import { createTerminalApi, type TerminalTransport } from "./terminal.ts"

export function signInTerminalPath(agent: string, methodId: string): string {
  return `/auth/${encodeURIComponent(agent)}/terminal?method=${encodeURIComponent(methodId)}`
}

export function createSignInApi(options?: { readonly transport?: TerminalTransport }): SignInApi {
  return {
    terminal(agent, methodId) {
      return createTerminalApi({ transport: options?.transport, url: signInTerminalPath(agent, methodId) })
    },
  }
}
