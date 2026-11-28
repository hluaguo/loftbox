import type { DesktopApi } from "./protocol.ts"

export type DesktopApiOptions = {
  readonly basePath?: string
}

const DEFAULT_BASE = "/desktop/"

export function createDesktopApi(options?: DesktopApiOptions): DesktopApi {
  const base = options?.basePath ?? DEFAULT_BASE
  return {
    viewerUrl(control) {
      return control ? `${base}?control=1` : base
    },
  }
}
