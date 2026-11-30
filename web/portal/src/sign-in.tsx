import { useSubscription } from "@loftbox/shared/effects"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { Button } from "@ui-sdk/solid/button"
import { createSignal, For, Show } from "solid-js"
import { portalApi, type PortalApi, type Provider } from "./api.ts"
import { signInError } from "./errors.ts"
import { ProductMark } from "./mark.tsx"

function label(value: string): string {
  const first = value.slice(0, 1).toUpperCase()
  return first + value.slice(1)
}

export function SignIn(props: { query: string; api?: PortalApi }) {
  const [providers, setProviders] = createSignal<readonly Provider[]>([])
  const [loadFailed, setLoadFailed] = createSignal(false)
  const [signingIn, setSigningIn] = createSignal<string | null>(null)
  const service = () => props.api ?? portalApi

  useSubscription(() => {
    let mounted = true
    const load = async () => {
      try {
        const list = await service().loadProviders()
        if (mounted) setProviders(list)
      } catch (error) {
        void error
        if (mounted) setLoadFailed(true)
      }
    }
    void load()
    return () => {
      mounted = false
    }
  })

  const params = () => new URLSearchParams(props.query)
  const signedOut = () => params().has("signedout")
  const error = () => signInError(params().get("error"))
  const many = () => providers().length > 1
  const presetLine = (provider: Provider) => many() && label(provider.name) !== label(provider.preset)
  const signingInName = () => signingIn()

  return (
    <main class="grid min-h-dvh place-items-center bg-canvas px-6 py-12">
      <div class="flex w-full max-w-sm flex-col items-center gap-6">
        <div class="flex flex-col items-center gap-2">
          <ProductMark />
          <p class="text-sm text-ink-muted">Sign in to open your workspace.</p>
        </div>
        <div class="flex w-full flex-col gap-3">
          <Show when={signedOut()}>
            <p class="text-sm text-ink">You're signed out.</p>
          </Show>
          <Show when={!signedOut() && error()}>
            {(sentence) => <p class="text-sm text-ink">{sentence()}</p>}
          </Show>
          <Show
            when={!loadFailed()}
            fallback={<p class="text-sm text-ink-muted">Couldn't load the sign-in providers.</p>}
          >
            <ul class="flex w-full flex-col gap-2">
              <For each={providers()}>
                {(provider) => (
                  <li>
                    <Button
                      disabled={signingInName() !== null && signingInName() !== provider.name}
                      class="ui-button-frame ui-btn-secondary flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-colors aria-disabled:opacity-55 motion-reduce:transition-none"
                      onClick={() => setSigningIn(provider.name)}
                      render={(buttonProps) => (
                        <a
                          {...buttonProps}
                          href={`/login?provider=${encodeURIComponent(provider.name)}`}
                        >
                          <span class="min-w-0 flex-1">
                            <Show
                              when={signingInName() === provider.name}
                              fallback={
                                <>
                                  <span class="block truncate text-sm font-medium text-ink">{label(provider.name)}</span>
                                  <Show when={presetLine(provider)}>
                                    <span class="block truncate text-xs text-ink-subtle">
                                      {provider.preset === "generic" ? "Single sign-on" : label(provider.preset)}
                                    </span>
                                  </Show>
                                </>
                              }
                            >
                              <span class="flex items-center gap-2 text-sm font-medium text-ink">
                                <Spinner class="size-4 text-ink-subtle" />
                                Signing in…
                              </span>
                            </Show>
                          </span>
                          <Show when={signingInName() !== provider.name}>
                            <Icon name="chevronRight" class="text-ink-subtle" />
                          </Show>
                        </a>
                      )}
                    />
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </div>
    </main>
  )
}
