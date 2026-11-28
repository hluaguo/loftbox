import type { AgentInfo, ElicitationAction } from "@loftbox/shared/api"
import { Icon } from "@loftbox/shared/ui/icon"
import { For, onSettled } from "solid-js"
import type { SignInPrompt, SignInState, VaultView } from "../state/workspace.ts"
import { accountBlurb, SignInCardBody } from "./sign-in.tsx"

function signedIn(agent: AgentInfo, signIn: SignInState | undefined, vault: VaultView | undefined): boolean {
  if (signIn?.busy === true || vault?.busy === true) return false
  if (agent.needsSignIn === true || vault?.lost === true || vault?.resetting === true) return false
  return agent.connected === true
}

function stateLabel(agent: AgentInfo, signIn: SignInState | undefined, vault: VaultView | undefined): string {
  if (signIn?.busy === true || vault?.busy === true) return "Signing in…"
  return signedIn(agent, signIn, vault) ? "Signed in" : "Not signed in"
}

export function Settings(props: {
  agents: readonly AgentInfo[]
  signIn: Record<string, SignInState>
  vaults: Record<string, VaultView>
  prompts: readonly SignInPrompt[]
  agent: string | null
  onSignInAgain: (agent: string) => void
  onMethod: (agent: string, methodId: string) => void
  onTerminal: (agent: string) => void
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
      <div class="mx-auto w-full max-w-2xl px-6 py-8">
        <h1 ref={heading} tabindex="-1" class="text-base font-semibold text-ink outline-none">
          Settings
        </h1>
        <section aria-label="Agent accounts" class="mt-8 flex flex-col gap-3">
          <h2 class="text-sm font-medium text-ink">Agent accounts</h2>
          <p class="text-xs/5 text-ink-muted">Gateway agents use your workspace's key instead, so they aren't listed here.</p>
          <For each={accounts()}>
            {(agent) => (
              <section
                ref={(element: HTMLElement) => {
                  sections.set(agent.name, element)
                }}
                aria-label={`Sign in to ${agent.label}`}
                class="flex flex-col gap-3 rounded-xl border border-line-strong bg-raised p-4"
              >
                <div class="flex items-start gap-3">
                  <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-ink">
                    <Icon name="lock" />
                  </span>
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div class="flex items-center gap-2">
                      <h3 class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{agent.label}</h3>
                      <span class="shrink-0 text-xs text-ink-subtle">{stateLabel(agent, props.signIn[agent.name], props.vaults[agent.name])}</span>
                    </div>
                    <p class="text-xs/5 text-ink-muted">{accountBlurb(agent.label)}</p>
                  </div>
                </div>
                <SignInCardBody
                  agent={agent}
                  state={props.signIn[agent.name]}
                  vault={props.vaults[agent.name]}
                  prompts={props.prompts.filter((prompt) => prompt.agent === agent.name)}
                  onSignInAgain={() => props.onSignInAgain(agent.name)}
                  onMethod={(methodId) => props.onMethod(agent.name, methodId)}
                  onTerminal={() => props.onTerminal(agent.name)}
                  onAnswer={props.onAnswer}
                />
              </section>
            )}
          </For>
        </section>
      </div>
    </div>
  )
}
