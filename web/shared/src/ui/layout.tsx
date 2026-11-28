import { createSignal } from "solid-js"
import { useWindowEvent } from "../effects.ts"

export type LayoutVariant = "compact" | "medium" | "expanded"

export type WorkspaceLayout = {
  readonly variant: LayoutVariant
  readonly railMode: "inline" | "drawer"
  readonly sideMode: "inline" | "sheet"
  readonly contentMaxWidth: number
}

export function deriveWorkspaceLayout(width: number): WorkspaceLayout {
  if (width < 640) return { variant: "compact", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 640 }
  if (width < 1024) return { variant: "medium", railMode: "drawer", sideMode: "sheet", contentMaxWidth: 768 }
  return { variant: "expanded", railMode: "inline", sideMode: "inline", contentMaxWidth: 768 }
}

export function useWorkspaceLayout(): () => WorkspaceLayout {
  const [layout, setLayout] = createSignal(deriveWorkspaceLayout(typeof window === "undefined" ? 1280 : window.innerWidth))
  useWindowEvent("resize", () => setLayout(deriveWorkspaceLayout(window.innerWidth)))
  return layout
}
