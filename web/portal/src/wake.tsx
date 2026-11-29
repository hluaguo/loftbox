import { useInterval, useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { Spinner } from "@loftbox/shared/ui/icon"
import { createSignal, Show } from "solid-js"
import { portalApi, type PortalApi } from "./api.ts"
import { ProductMark } from "./mark.tsx"

type Phase = "waking" | "starting" | "failed"

export function Wake(props: { navigate: (url: string) => void; api?: PortalApi }) {
  const [phase, setPhase] = createSignal<Phase>("waking")
  const service = () => props.api ?? portalApi
  let mounted = true
  let polling = false

  const check = async () => {
    if (!mounted || polling || phase() === "failed") return
    polling = true
    try {
      const view = await service().loadWorkspace()
      if (!mounted) return
      if (view.state === "running") {
        mounted = false
        props.navigate("/")
        return
      }
      if (view.state === "failed") setPhase("failed")
      else if (view.state === "starting") setPhase("starting")
      else setPhase("waking")
    } catch (error) {
      void error
    } finally {
      polling = false
    }
  }

  const wake = async () => {
    try {
      await service().wakeWorkspace()
    } catch (error) {
      void error
      if (mounted) setPhase("failed")
      return
    }
    await check()
  }

  useSubscription(() => {
    void wake()
    return () => {
      mounted = false
    }
  })

  useInterval(() => {
    void check()
  }, 1000)

  const retry = () => {
    setPhase("waking")
    void wake()
  }

  const label = () => (phase() === "starting" ? "Starting your workspace…" : "Waking your workspace…")

  return (
    <main class="grid min-h-dvh place-items-center bg-canvas px-6 py-12">
      <div class="flex w-full max-w-sm flex-col items-center gap-6">
        <ProductMark />
        <Show
          when={phase() === "failed"}
          fallback={
            <p class="flex items-center gap-2 text-sm text-ink-muted">
              <Spinner class="size-4" />
              <span class="ui-shimmer-text">{label()}</span>
            </p>
          }
        >
          <div class="flex flex-col items-center gap-3">
            <p class="text-sm text-ink">Your workspace didn't start.</p>
            <Button variant="secondary" onClick={retry}>
              Try again
            </Button>
          </div>
        </Show>
      </div>
    </main>
  )
}
