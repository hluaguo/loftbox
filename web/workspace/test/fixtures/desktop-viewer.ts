import { desktopControlMessage, type DesktopControlPhase } from "@loftbox/shared/api"
import { screen } from "@solidjs/testing-library"

export function reportDesktopControl(phase: DesktopControlPhase, frame?: HTMLIFrameElement): void {
  const desktop = frame ?? (screen.getByTitle("Workspace desktop") as HTMLIFrameElement)
  window.dispatchEvent(
    new MessageEvent("message", {
      data: desktopControlMessage(phase),
      origin: window.location.origin,
      source: desktop.contentWindow,
    }),
  )
}
