import type { DesktopApi } from "@loftbox/shared/api"

export type FakeDesktop = DesktopApi & {
  readonly control: () => boolean
  readonly onControl: (listener: (control: boolean) => void) => () => void
}

export function createFakeDesktop(): FakeDesktop {
  let control = false
  const listeners = new Set<(control: boolean) => void>()
  return {
    wake: async () => undefined,
    viewerUrl(next, attempt) {
      if (next !== control) {
        control = next
        for (const listener of listeners) listener(next)
      }
      return next ? `/desktop/?control=1&attempt=${attempt}` : "/desktop/"
    },
    control: () => control,
    onControl(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
