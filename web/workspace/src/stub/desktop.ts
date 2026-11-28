import type { DesktopApi } from "@loftbox/shared/api"

export type StubDesktop = DesktopApi & {
  readonly control: () => boolean
  readonly onControl: (listener: (control: boolean) => void) => () => void
}

export function createStubDesktop(): StubDesktop {
  let control = false
  const listeners = new Set<(control: boolean) => void>()
  return {
    viewerUrl(next) {
      if (next !== control) {
        control = next
        for (const listener of listeners) listener(next)
      }
      return `${import.meta.env.BASE_URL}stub-desktop.html${next ? "?control=1" : ""}`
    },
    control: () => control,
    onControl(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
