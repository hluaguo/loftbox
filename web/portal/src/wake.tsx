import { useInterval, useSubscription } from "@loftbox/shared/effects"
import { HttpError } from "@loftbox/shared/api"
import { Button } from "@loftbox/shared/ui/button"
import { Spinner } from "@loftbox/shared/ui/icon"
import { createSignal, Show } from "solid-js"
import { portalApi, type PortalApi, type WorkspaceView } from "./api.ts"
import { ProductMark } from "./mark.tsx"

type Phase = "waking" | "queued" | "starting" | "failed" | "disconnected" | "signed-out"

export function Wake(props: { navigate: (url: string) => void; api?: PortalApi }) {
  const [phase, setPhase] = createSignal<Phase>("waking")
  const [view, setView] = createSignal<WorkspaceView | null>(null)
  const service = () => props.api ?? portalApi
  let mounted = true
  let polling = false
  let waking = false

  const applyView = (next: WorkspaceView) => {
    if (!mounted) return
    setView(next)
    if (next.state === "running") {
      mounted = false
      props.navigate("/")
    } else if (next.state === "failed" || next.state === "stopped") setPhase("failed")
    else setPhase(next.state)
  }

  const failedRequest = (error: unknown) => {
    if (!mounted) return
    if (error instanceof HttpError && error.status === 401) setPhase("signed-out")
    else if (error instanceof HttpError && error.status === 403) setPhase("failed")
    else setPhase("disconnected")
  }

  const check = async () => {
    if (!mounted || polling || waking || phase() === "failed" || phase() === "signed-out") return
    polling = true
    try {
      applyView(await service().loadWorkspace())
    } catch (error) {
      failedRequest(error)
    } finally {
      polling = false
    }
  }

  const wake = async () => {
    if (!mounted || waking) return
    waking = true
    try {
      applyView(await service().wakeWorkspace())
    } catch (error) {
      failedRequest(error)
      return
    } finally {
      waking = false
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
    setView(null)
    void wake()
  }

  const label = () => (phase() === "starting" ? "Starting your workspace…" : "Waking your workspace…")

  return (
    <main class="grid min-h-dvh place-items-center bg-canvas px-6 py-12">
      <div class="flex w-full max-w-sm flex-col items-center gap-6">
        <ProductMark />
        <div class="flex min-h-28 w-full flex-col items-center justify-start"><Show
          when={phase() === "failed" || phase() === "signed-out" || phase() === "disconnected"}
          fallback={
            <output class="flex flex-col items-center gap-2 text-center text-sm text-ink-muted">
              <span class="flex items-center gap-2">
                <Spinner class="size-4" />
                <span>{label()}</span>
              </span>
              <Show when={phase() === "queued"}>
                <span>{view()?.reason?.startsWith("waiting for memory:") ? "Waiting for enough memory to start your workspace." : "Waiting for an available workspace slot."}</span>
                <Show when={view()?.queuePosition}>{(position) => <span class="text-xs text-ink-subtle">Position {position()} in the queue</span>}</Show>
              </Show>
            </output>
          }
        >
          <div class="flex flex-col items-center gap-3 text-center">
            <Show when={phase() === "signed-out"}>
              <output class="text-sm text-ink">Your sign-in has expired.</output>
              <Button variant="secondary" onClick={() => props.navigate("/")}>Sign in again</Button>
            </Show>
            <Show when={phase() === "disconnected"}>
              <output class="text-sm text-ink">Can't reach your workspace right now. Retrying…</output>
              <Button variant="secondary" onClick={() => void check()}>Check again</Button>
            </Show>
            <Show when={phase() === "failed"}>
              <output class="text-sm text-ink">Your workspace didn't start.</output>
              <Show when={view()?.reason}><p class="text-xs text-ink-muted">Contact your administrator if this keeps happening.</p></Show>
              <Button variant="secondary" onClick={retry}>Try again</Button>
            </Show>
          </div>
        </Show></div>
      </div>
    </main>
  )
}
