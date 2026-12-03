import type { Loftd } from "@loftbox/shared/api"
import { connectAcpSocket, createDesktopApi, createFilesApi, createSignInApi, createStatusApi, createTerminalApi, workspaceSocketUrl } from "@loftbox/shared/api"

export function createLiveLoftd(): Loftd {
  return {
    sessions: connectAcpSocket(workspaceSocketUrl("/acp/ws")),
    files: createFilesApi(),
    desktop: createDesktopApi(),
    terminal: createTerminalApi(),
    signIn: createSignInApi(),
    status: createStatusApi(),
  }
}
