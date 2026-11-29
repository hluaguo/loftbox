import type { DesktopApi } from "./protocol.ts"

export type DesktopApiOptions = {
  readonly basePath?: string
}

export const DESKTOP_CONTROL_MESSAGE = "loftbox/desktop/control"

export type DesktopControlPhase = "held" | "refused" | "watching"

export type DesktopControlMessage = {
  readonly type: typeof DESKTOP_CONTROL_MESSAGE
  readonly phase: DesktopControlPhase
}

export type DesktopControlTarget = {
  readonly parent: { postMessage(message: unknown, targetOrigin: string): void } | null
  readonly location: { readonly origin: string }
}

const DEFAULT_BASE = "/desktop/"

export function createDesktopApi(options?: DesktopApiOptions): DesktopApi {
  const base = options?.basePath ?? DEFAULT_BASE
  return {
    viewerUrl(control, attempt) {
      return control ? `${base}?control=1&attempt=${attempt}` : base
    },
  }
}

export function desktopControlMessage(phase: DesktopControlPhase): DesktopControlMessage {
  return { type: DESKTOP_CONTROL_MESSAGE, phase }
}

export function desktopControlPhase(data: unknown): DesktopControlPhase | null {
  if (typeof data !== "object" || data === null) return null
  const message = data as Partial<DesktopControlMessage>
  if (message.type !== DESKTOP_CONTROL_MESSAGE) return null
  switch (message.phase) {
    case "held":
    case "refused":
    case "watching":
      return message.phase
    default:
      return null
  }
}

export function reportDesktopControl(target: DesktopControlTarget, phase: DesktopControlPhase): void {
  if (target.parent === null) return
  target.parent.postMessage(desktopControlMessage(phase), target.location.origin)
}
