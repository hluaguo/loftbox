import { createContext, useContext } from "solid-js"

export type Clipboard = {
  writeText(text: string): Promise<void>
}

const systemClipboard: Clipboard = {
  async writeText(text) {
    await navigator.clipboard.writeText(text)
  },
}

export const ClipboardContext = createContext<Clipboard>(systemClipboard)

export function useClipboard(): Clipboard {
  return useContext(ClipboardContext)
}
