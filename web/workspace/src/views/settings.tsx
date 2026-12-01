import type { JSX } from "@solidjs/web"
import type { Account, AccountAction, AgentInfo, ElicitationAction, SessionSummary } from "@loftbox/shared/api"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { For, onSettled, Show } from "solid-js"
import type { SignInPrompt, SignInState, VaultView } from "../state/workspace.ts"
import { SignInCardBody } from "./sign-in.tsx"

function signedIn(agent: AgentInfo, signIn: SignInState | undefined, vault: VaultView | undefined): boolean {
  if (signIn?.busy === true || vault?.busy === true) return false
  if (agent.needsSignIn === true || vault?.lost === true || vault?.resetting === true) return false
  return agent.connected === true
}

function stateLabel(agent: AgentInfo, signIn: SignInState | undefined, vault: VaultView | undefined): string {
  if (signIn?.busy === true || vault?.busy === true) return "Signing in…"
  if (agent.accountManagement) {
    if (agent.providerAccount?.state === "signed-in") return "Signed in"
    if (agent.providerAccount?.state === "signed-out") return "Not signed in"
    return agent.connected && !agent.providerAccount ? "Checking account…" : "Account unavailable"
  }
  return signedIn(agent, signIn, vault) ? "Signed in" : "Not signed in"
}

export function Settings(props: {
  defaultAgentPicker?: JSX.Element
  account?: Account
  agents: readonly AgentInfo[]
  signIn: Record<string, SignInState>
  vaults: Record<string, VaultView>
  prompts: readonly SignInPrompt[]
  sessions: readonly SessionSummary[]
  onAccountAction: (agent: string, action: AccountAction) => void
  agent: string | null
  onSignInAgain: (agent: string) => void
  onMethod: (agent: string, methodId: string) => void
  onTerminal: (agent: string) => void
  onTerminalFailed?: (agent: string) => void
  onAnswer: (requestId: string, action: ElicitationAction) => void
}) {
  const accounts = () => props.agents.filter((agent) => agent.signIn === "user")
  const sections = new Map<string, HTMLElement>()
  let heading: HTMLHeadingElement | undefined
  onSettled(() => {
    queueMicrotask(() => {
      heading?.focus()
      if (props.agent) sections.get(props.agent)?.scrollIntoView({ block: "nearest" })
    })
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div class="mx-auto w-full max-w-3xl px-6 pt-4 pb-12">
        <h1
          ref={(element) => {
            heading = element
          }}
          tabindex="-1"
          class="w-fit text-xl font-semibold tracking-tight text-ink"
        >
          Settings
        </h1>
        <Show when={props.account}>
          {(account) => (
            <section aria-label="Account" class="mt-8 flex flex-col">
              <h2 class="text-sm font-medium text-ink">Account</h2>
              <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3">
                <div class="flex min-w-0 flex-col gap-0.5">
                  <span class="truncate text-[13px] text-ink">{account().name || account().email || "Your account"}</span>
                  <Show when={account().email}><span class="truncate text-xs text-ink-muted">{account().email}</span></Show>
                </div>
                <div class="flex items-center gap-2">
                  <Show when={account().role === "admin" && account().portal.length > 0}>
                    <a
                      href={`${account().portal}/admin/`}
                      class="ui-button-frame ui-btn-secondary inline-flex h-7 items-center rounded-lg px-3 text-[13px] font-medium"
                    >
                      Open admin
                    </a>
                  </Show>
                  <form method="post" action="/_loftbox/logout">
                    <BaseButton
                      type="submit"
                      class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center rounded-lg px-3 text-[13px] font-medium"
                    >
                      Sign out
                    </BaseButton>
                  </form>
                </div>
              </div>
            </section>
          )}
        </Show>
        {props.defaultAgentPicker}
        <section aria-label="Agent accounts" class="mt-8 flex flex-col">
          <h2 class="text-sm font-medium text-ink">Agent accounts</h2>
          <p class="mt-1 text-xs/5 text-ink-muted">Gateway agents use your workspace's key instead, so they aren't listed here.</p>
          <Show when={accounts().length > 0}>
            <div class="mt-3 flex flex-col divide-y divide-line rounded-xl border border-line px-4">
              <For each={accounts().map((agent) => agent.name)}>
                {(name) => (
                  <Show when={props.agents.find((agent) => agent.name === name)}>
                    {(agent) => (
                      <section
                        ref={(element: HTMLElement) => {
                          sections.set(name, element)
                        }}
                        aria-label={`Sign in to ${agent().label}`}
                        class="flex flex-col gap-3 py-4"
                      >
                        <SignInCardBody
                          agent={agent()}
                          state={props.signIn[name]}
                          status={stateLabel(agent(), props.signIn[name], props.vaults[name])}
                          vault={props.vaults[name]}
                          working={props.sessions.some((session) => session.agent === name && session.busy)}
                          onAccountAction={(action) => props.onAccountAction(name, action)}
                          prompts={props.prompts.filter((prompt) => prompt.agent === name)}
                          onSignInAgain={() => props.onSignInAgain(name)}
                          onMethod={(methodId) => props.onMethod(name, methodId)}
                          onTerminal={() => props.onTerminal(name)}
                          onTerminalFailed={() => props.onTerminalFailed?.(name)}
                          onAnswer={props.onAnswer}
                        />
                      </section>
                    )}
                  </Show>
                )}
              </For>
            </div>
          </Show>
        </section>
      </div>
    </div>
  )
}
