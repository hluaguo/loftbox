import { createEffect, createSignal, onCleanup } from "solid-js"

export function useSubscription(subscribe: () => () => void): void {
  onCleanup(subscribe())
}

export function useInterval(callback: () => void, ms: number): void {
  const timer = setInterval(callback, ms)
  onCleanup(() => clearInterval(timer))
}

export function useNow(ms = 1000): () => number {
  const [now, setNow] = createSignal(Date.now())
  useInterval(() => setNow(Date.now()), ms)
  return now
}

export function useTimeout(): (callback: () => void, ms: number) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))
  return (callback, ms) => {
    clearTimeout(timer)
    timer = setTimeout(callback, ms)
  }
}

export type StickToBottom = {
  readonly pinned: () => boolean
  readonly toBottom: () => void
}

export function useStickToBottom(element: () => HTMLElement | undefined, track: () => unknown): StickToBottom {
  const [pinned, setPinned] = createSignal(true)
  let stuck = true
  createEffect(
    () => {
      track()
      return element()
    },
    (el) => {
      if (!el) return
      const onScroll = () => {
        stuck = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        setPinned(stuck)
      }
      el.addEventListener("scroll", onScroll, { passive: true })
      if (stuck) el.scrollTop = el.scrollHeight
      return () => el.removeEventListener("scroll", onScroll)
    },
  )
  return {
    pinned,
    toBottom: () => {
      const el = element()
      if (!el) return
      stuck = true
      setPinned(true)
      el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
    },
  }
}
