import { createEffect, createSignal, onCleanup, untrack } from "solid-js"

export function useWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: AddEventListenerOptions,
): void {
  if (typeof window === "undefined") return
  window.addEventListener(type, handler, options)
  onCleanup(() => window.removeEventListener(type, handler, options))
}

export function useDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: AddEventListenerOptions,
): void {
  if (typeof document === "undefined") return
  document.addEventListener(type, handler, options)
  onCleanup(() => document.removeEventListener(type, handler, options))
}

export function useDelayedValue<T>(
  source: () => T,
  immediate: (value: T) => boolean,
  showMs = 400,
  minVisibleMs = 400,
): () => T {
  const initial = untrack(source)
  const [shown, setShown] = createSignal<T>(() => initial)
  const reveal = (value: T) => setShown(() => value)
  let immediateShown = immediate(initial)
  let visibleUntil = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearPending = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  createEffect(source, (next) => {
    clearPending()
    if (immediate(next)) {
      const hold = visibleUntil - Date.now()
      const settle = () => {
        timer = undefined
        immediateShown = true
        reveal(next)
      }
      if (!immediateShown && hold > 0) timer = setTimeout(settle, hold)
      else settle()
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      immediateShown = false
      visibleUntil = Date.now() + minVisibleMs
      reveal(next)
    }, showMs)
  })

  onCleanup(clearPending)
  return shown
}

export function useTrackedEffect<T>(compute: () => T, effect: (value: T) => void): void {
  createEffect(compute, effect)
}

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
      const keepBottom = () => { if (stuck) el.scrollTop = el.scrollHeight }
      keepBottom()
      const observer = new ResizeObserver(keepBottom)
      observer.observe(el)
      if (el.firstElementChild) observer.observe(el.firstElementChild)
      return () => { observer.disconnect(); el.removeEventListener("scroll", onScroll) }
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

export type Expiries = {
  readonly active: () => readonly string[]
  readonly start: (key: string) => void
  readonly clear: (key: string) => void
}

export function useExpiries(ms: number): Expiries {
  const [active, setActive] = createSignal<readonly string[]>([])
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const drop = (key: string) => setActive((current) => current.filter((entry) => entry !== key))
  const stop = (key: string) => {
    const timer = timers.get(key)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(key)
  }
  const start = (key: string) => {
    stop(key)
    setActive((current) => (current.includes(key) ? current : [...current, key]))
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key)
        drop(key)
      }, ms),
    )
  }
  const clear = (key: string) => {
    stop(key)
    drop(key)
  }
  onCleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  })
  return { active, start, clear }
}
