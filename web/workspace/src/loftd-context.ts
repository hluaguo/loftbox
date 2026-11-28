import type { Loftd } from "@loftbox/shared/api"
import { createContext, useContext } from "solid-js"

export const LoftdContext = createContext<Loftd>()

export function useLoftd(): Loftd {
  return useContext(LoftdContext)
}
