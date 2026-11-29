import { createStatusApi, reportDesktopControl, type DesktopControlPhase, type StatusApi } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { Show } from "solid-js"
import { createViewerSession, type Phase, type RfbFactory } from "./session.ts"

export type AppProps = {
  readonly rfb: RfbFactory
  readonly query?: string
  readonly status?: StatusApi
  readonly report?: (phase: DesktopControlPhase) => void
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
}

export const desktopSocketUrl = (control: boolean): string => (control ? "/desktop/ws?control=1" : "/desktop/ws")

const lines: Record<Phase, string> = {
  connecting: "Connecting…",
  connected: "Connected",
  lost: "Lost the connection",
}

export function App(props: AppProps) {
  const query = () => new URLSearchParams(props.query ?? window.location.search)
  const control = () => query().get("control") === "1"
  const attempt = () => {
    const raw = query().get("attempt")
    if (raw === null) return undefined
    const value = Number(raw)
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  const wiring = () => ({
    rfb: props.rfb,
    status: props.status ?? createStatusApi(),
    report: props.report ?? ((phase: DesktopControlPhase) => reportDesktopControl(window, phase, attempt())),
    retryBaseMs: props.retryBaseMs,
    retryMaxMs: props.retryMaxMs,
  })
  const session = createViewerSession({ control: control(), socketUrl: desktopSocketUrl, ...wiring() })
  useSubscription(() => () => session.dispose())
  const line = () => {
    switch (session.control()) {
      case "held":
        return "You're in control of this desktop"
      case "refused":
        return "Someone else is controlling this desktop"
      default:
        return lines[session.phase()]
    }
  }
  return (
    <main class="relative flex h-dvh w-full flex-col overflow-hidden bg-sunken">
      <div ref={(el) => session.attach(el)} class="min-h-0 w-full flex-1" />
      <div class="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 px-3 py-2">
        <output
          class="pointer-events-auto max-w-full truncate rounded-full border border-line bg-raised px-3 py-1 text-xs text-ink-muted"
        >
          {line()}
        </output>
        <Show when={session.phase() === "lost" && session.control() !== "refused"}>
          <Button size="xs" variant="secondary" class="pointer-events-auto" onClick={() => session.reconnect()}>
            Reconnect
          </Button>
        </Show>
      </div>
    </main>
  )
}
