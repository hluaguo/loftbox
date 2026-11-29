import type { Loftd } from "@loftbox/shared/api"
import { connectAcpSocket, createDesktopApi, createFilesApi, createRoutinesApi, createSignInApi, createStatusApi, createTerminalApi, workspaceSocketUrl } from "@loftbox/shared/api"

export function createLiveLoftd(): Loftd {
  return {
    routines: createRoutinesApi(),
    sessions: connectAcpSocket(workspaceSocketUrl("/acp/ws")),
    files: createFilesApi(),
    desktop: createDesktopApi(),
    terminal: createTerminalApi(),
    signIn: createSignInApi(),
    status: createStatusApi(),
  }
}
