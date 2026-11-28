import type { Connector } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { createSignal, For, Match, onSettled, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"

function ConnectorAction(props: { connector: Connector }) {
  const { connectors } = useLoftd()
  return (
    <Switch>
      <Match when={props.connector.state === "connected"}>
        <span class="inline-flex items-center gap-1 text-xs text-success">
          <Icon name="check" class="size-3.5" />
          Connected
        </span>
      </Match>
      <Match when={props.connector.state === "available"}>
        <Button size="xs" variant="primary" aria-label={`Connect ${props.connector.name}`} onClick={() => connectors.connect(props.connector.id)}>
          Connect
        </Button>
      </Match>
      <Match when={props.connector.state === "connecting"}>
        <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
          <Spinner class="size-3" />
          Signing in…
        </span>
      </Match>
      <Match when={props.connector.state === "needs-admin"}>
        <Button size="xs" variant="secondary" aria-label={`Ask your admin for ${props.connector.name}`} onClick={() => connectors.requestAccess(props.connector.id)}>
          Ask admin
        </Button>
      </Match>
      <Match when={props.connector.state === "requested"}>
        <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
          <Icon name="check" class="size-3.5" />
          Asked
        </span>
      </Match>
    </Switch>
  )
}

function connectorHint(connector: Connector): string {
  switch (connector.state) {
    case "connecting":
      return "Finish signing in in the new browser tab"
    case "needs-admin":
      return "Not turned on for your workspace"
    case "requested":
      return "Your admin has been asked"
    default:
      return connector.description
  }
}

export function Connectors() {
  const { connectors } = useLoftd()
  const [list, setList] = createSignal<readonly Connector[]>([])
  const refresh = () => {
    void connectors.list().then(setList)
  }
  refresh()
  useSubscription(() => connectors.subscribe(refresh))
  let heading: HTMLHeadingElement | undefined
  onSettled(() => {
    queueMicrotask(() => heading?.focus())
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div class="mx-auto w-full max-w-2xl px-6 py-8">
        <h1 ref={heading} tabindex="-1" class="text-base font-semibold text-ink">
          Connectors
        </h1>
        <p class="mt-1 text-sm/6 text-ink-muted">
          Your admin chooses which apps your workspace can use. New connections apply to tasks you start next.
        </p>
        <section aria-label="Connectors" class="mt-6">
          <Show
            when={list().length > 0}
            fallback={
              <EmptyState icon="plug" title="No apps are turned on yet">
                When your admin turns one on, it appears here.
              </EmptyState>
            }
          >
            <ul class="flex flex-col gap-px rounded-xl border border-line bg-raised p-1">
              <For each={list()}>
                {(connector) => (
                  <li class="flex items-center gap-3 rounded-lg px-3 py-2">
                    <span class="grid size-7 shrink-0 place-items-center rounded-lg bg-sunken text-xs font-semibold text-ink-muted" aria-hidden="true">
                      {connector.name.charAt(0)}
                    </span>
                    <span class="flex min-w-0 flex-1 flex-col">
                      <span class="flex items-center gap-1 truncate text-[13px] font-medium">
                        {connector.name}
                        <Show when={connector.state === "needs-admin" || connector.state === "requested"}>
                          <Icon name="lock" class="size-3 text-ink-subtle" />
                        </Show>
                      </span>
                      <span class="truncate text-xs text-ink-subtle">{connectorHint(connector)}</span>
                    </span>
                    <ConnectorAction connector={connector} />
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </div>
    </div>
  )
}
