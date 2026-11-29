import { desktopControlMessage, type DesktopControlPhase } from "@loftbox/shared/api"
import { screen } from "@solidjs/testing-library"

export function reportDesktopControl(phase: DesktopControlPhase, frame?: HTMLIFrameElement): void {
  const desktop = frame ?? (screen.getByTitle("Workspace desktop") as HTMLIFrameElement)
  const raw = new URL(desktop.getAttribute("src") ?? "", window.location.href).searchParams.get("attempt")
  const attempt = raw === null ? undefined : Number(raw)
  window.dispatchEvent(
    new MessageEvent("message", {
      data: desktopControlMessage(phase, attempt),
      origin: window.location.origin,
      source: desktop.contentWindow,
    }),
  )
}
