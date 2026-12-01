import type { AuthMethod } from "@agentclientprotocol/sdk"
import type { AccountAction, AgentInfo, ElicitationAction, TerminalSession } from "@loftbox/shared/api"
import { useDocumentEvent, useStickToBottom, useSubscription, useTimeout } from "@loftbox/shared/effects"
import { Button } from "@loftbox/shared/ui/button"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { useClipboard } from "@loftbox/shared/ui/clipboard"
import { LiveStatus } from "@loftbox/shared/ui/status"
import { Input } from "@ui-sdk/solid/input"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useLoftd } from "../loftd-context.ts"
import { ProviderAccountDetails } from "./provider-account.tsx"
import type { SignInPrompt, SignInState, VaultView } from "../state/workspace.ts"

const ESC = 27
const BEL = 7

export function plainTerminalText(raw: string): string {
  let out = ""
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code === ESC) {
      const next = raw[i + 1]
      if (next === "[") {
        i += 2
        while (i < raw.length && !(raw.charCodeAt(i) >= 0x40 && raw.charCodeAt(i) <= 0x7e)) i += 1
      } else if (next === "]") {
        i += 2
        while (i < raw.length && raw.charCodeAt(i) !== BEL && !(raw.charCodeAt(i) === ESC && raw[i + 1] === "\\")) i += 1
        if (raw.charCodeAt(i) === ESC) i += 1
      } else i += 1
      continue
    }
    if (code === 13 || (code < 32 && code !== 10 && code !== 9)) continue
    out += raw[i]
  }
  return out
}

export function signInMethods(agent: AgentInfo): AuthMethod[] {
  const methods = (agent.authMethods ?? []).filter((method) => {
    const meta = method["_meta"] ?? {}
    return !("gateway" in meta) && !("api-key" in meta)
  })
  const ids = new Set(methods.map((method) => method.id))
  return methods.filter((method) => !(ids.has(`${method.id}-device-code`) && !("type" in method && method.type === "terminal")))
}

export function deviceCode(message: string): string | null {
  const last = message.trim().split(/\s+/).at(-1)?.replace(/[.,;:!?]+$/, "") ?? ""
  return /^[A-Za-z0-9]{4,}(?:-[A-Za-z0-9]{4,})+$/.test(last) ? last : null
}

function isTerminal(method: AuthMethod): boolean {
  return "type" in method && method.type === "terminal"
}

function Linked(props: { text: string }) {
  const parts = () => props.text.split(/(https:\/\/[^\s"'<>]+)/)
  return (
    <For each={parts()}>
      {(part) => (
        <Show when={part.startsWith("https://")} fallback={part}>
          <a href={part} target="_blank" rel="noopener noreferrer" class="break-all text-accent-ink underline">
            {part}
          </a>
        </Show>
      )}
    </For>
  )
}

type TerminalView = { readonly session: TerminalSession; readonly output: () => string; readonly open: () => boolean }

function SignInTerminal(props: { view: TerminalView }) {
  const [line, setLine] = createSignal("")
  const [scroller, setScroller] = createSignal<HTMLPreElement>()
  useSubscription(() => () => props.view.session.close())
  useStickToBottom(scroller, () => props.view.output())
  return (
    <div class="flex flex-col overflow-hidden rounded-lg border border-line bg-sunken font-mono text-xs/5 text-ink">
      <pre ref={setScroller} aria-label="Sign-in output" class="max-h-60 min-h-24 overflow-y-auto px-3 pt-3 whitespace-pre-wrap">
        <Linked text={props.view.output()} />
      </pre>
      <Show when={props.view.open()}>
        <form
          class="flex items-center gap-2 border-t border-line px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (props.view.session.write(`${line()}\r`) !== false) setLine("")
          }}
        >
          <span aria-hidden="true" class="text-ink-subtle">›</span>
          <Input
            aria-label="Sign-in input"
            data-agent-secret=""
            autocomplete="off"
            spellcheck={false}
            value={line()}
            onValueChange={(value) => setLine(value)}
            class="min-w-0 flex-1 bg-transparent outline-none"
          />
        </form>
      </Show>
    </div>
  )
}

function CopyButton(props: { value: string }) {
  const clipboard = useClipboard()
  const [copied, setCopied] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const later = useTimeout()
  const copy = async () => {
    try {
      await clipboard.writeText(props.value)
      setFailed(false)
      setCopied(true)
      later(() => setCopied(false), 2000)
    } catch (error) {
      void error
      setCopied(false)
      setFailed(true)
    }
  }
  return (
    <Button size="xs" variant="ghost" class={copied() ? "ui-icon-pop" : undefined} onClick={() => void copy()}>
      {copied() ? "Copied" : failed() ? "Couldn't copy" : "Copy"}
    </Button>
  )
}

function acceptedHost(url: string): string {
  try {
    return new URL(url).host
  } catch (error) {
    void error
    return url
  }
}

function Accepted(props: { url: string }) {
  return (
    <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted">
      <Spinner class="size-3.5" />
      Finish signing in on {acceptedHost(props.url)}. This page continues by itself.
    </span>
  )
}

function OpenLink(props: { url: string; label: string; onAnswer: (action: ElicitationAction) => void }) {
  return (
    <a
      href={props.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => props.onAnswer("accept")}
      class="ui-button-frame ui-btn-primary inline-flex h-7 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium whitespace-nowrap select-none"
    >
      <Icon name="external" />
      {props.label}
    </a>
  )
}

function DeviceCodePrompt(props: { prompt: SignInPrompt; code: string; onAnswer: (action: ElicitationAction) => void; onCancel?: () => void; cancelling?: boolean }) {
  return (
    <div class="flex flex-col gap-3 rounded-lg border border-line bg-sunken p-3">
      <Show when={!props.prompt.accepted || props.onCancel !== undefined} fallback={<Accepted url={props.prompt.url} />}>
        <Show when={props.prompt.accepted}><Accepted url={props.prompt.url} /></Show>
        <ol class="flex list-decimal flex-col gap-2 ps-5 marker:text-xs marker:text-ink-subtle">
          <li class="flex flex-col gap-1">
            <span class="text-xs/5 text-ink">Open this link in your browser</span>
            <span class="flex flex-wrap items-center gap-2">
              <span class="min-w-0 font-mono text-xs break-all text-ink">{props.prompt.url}</span>
              <CopyButton value={props.prompt.url} />
            </span>
          </li>
          <li class="flex flex-col gap-1">
            <span class="text-xs/5 text-ink">Enter this code</span>
            <span class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-xl font-medium tabular-nums text-ink">{props.code}</span>
              <CopyButton value={props.code} />
            </span>
          </li>
        </ol>
        <div class="flex flex-wrap items-center gap-2">
          <OpenLink url={props.prompt.url} label="Open link" onAnswer={(action) => { if (!props.prompt.accepted) props.onAnswer(action) }} />
          <Button size="sm" variant="ghost" disabled={props.cancelling} onClick={() => props.onCancel ? props.onCancel() : props.onAnswer("decline")}>
            {props.cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        </div>
      </Show>
    </div>
  )
}

function LinkPrompt(props: { prompt: SignInPrompt; onAnswer: (action: ElicitationAction) => void }) {
  return (
    <div class="flex flex-col gap-2 rounded-lg border border-line bg-sunken p-3">
      <p class="text-xs/5 text-ink">{props.prompt.message}</p>
      <Show when={!props.prompt.accepted} fallback={<Accepted url={props.prompt.url} />}>
        <div class="flex flex-wrap items-center gap-2">
          <OpenLink url={props.prompt.url} label={`Open ${acceptedHost(props.prompt.url)}`} onAnswer={props.onAnswer} />
          <Button size="sm" variant="ghost" onClick={() => props.onAnswer("decline")}>
            Cancel
          </Button>
        </div>
      </Show>
    </div>
  )
}

export type SignInCardProps = {
  agent: AgentInfo
  state: SignInState | undefined
  status: string
  vault?: VaultView | undefined
  working?: boolean
  onAccountAction?: (action: AccountAction) => void
  prompts: readonly SignInPrompt[]
  onSignInAgain?: () => void
  onMethod: (methodId: string) => void
  onTerminal: () => void
  onTerminalFailed?: () => void
  onAnswer: (requestId: string, action: ElicitationAction) => void
}

function signInLine(label: string, status: string): string {
  if (status.startsWith("Signing")) return `${label} is signing in.`
  if (status.startsWith("Signed")) return `${label} is signed in.`
  if (status === "Not signed in") return `${label} isn't signed in.`
  return `${label}: ${status}.`
}

export function accountBlurb(label: string): string {
  return `${label} uses your own account, not your workspace's.`
}

export function SignInCardBody(props: SignInCardProps) {
  const { signIn } = useLoftd()
  const [terminal, setTerminal] = createSignal<TerminalView | null>(null)
  const [confirming, setConfirming] = createSignal(false)
  let terminalAttempt = 0
  useSubscription(() => () => {
    terminalAttempt += 1
    const current = terminal()
    if (current) {
      current.session.close()
      props.onTerminalFailed?.()
    }
  })
  const methods = () => signInMethods(props.agent)
  const managed = () => props.agent.accountManagement === true && props.onAccountAction !== undefined
  const canConnect = () => !managed() || props.agent.providerAccount?.state === "signed-out"
  const cancelLogin = () => props.onAccountAction?.("account.cancel")
  const lost = () => props.vault?.lost === true
  const preparing = () => props.vault?.busy === true
  const busy = () => props.state?.busy === true || terminal() !== null || preparing()
  const cancelReset = () => setConfirming(false)
  const resetVault = () => {
    setConfirming(false)
    props.onSignInAgain?.()
  }
  useDocumentEvent("keydown", (event) => {
    if (event.key !== "Escape" || !confirming()) return
    event.preventDefault()
    cancelReset()
  })
  const start = (method: AuthMethod) => {
    if (!isTerminal(method)) {
      props.onMethod(method.id)
      return
    }
    const attempt = ++terminalAttempt
    const [output, setOutput] = createSignal("")
    const [open, setOpen] = createSignal(false)
    const onTerminalFailed = props.onTerminalFailed
    let ended = false
    const fail = () => {
      if (attempt !== terminalAttempt || ended) return
      ended = true
      setOpen(false)
      setTerminal(null)
      onTerminalFailed?.()
    }
    props.onTerminal()
    try {
      let raw = ""
      const session = signIn.terminal(props.agent.name, method.id).open(
        (text) => {
          if (attempt !== terminalAttempt || ended) return
          raw = (raw + text).slice(-128 * 1024)
          setOutput(plainTerminalText(raw))
        },
        (close) => {
          if (attempt !== terminalAttempt || ended) return
          ended = true
          setOpen(false)
          setTerminal(null)
          if (!close || !close.opened || close.code !== 1000 || close.reason !== "exited") onTerminalFailed?.()
        },
      )
      void session.ready.then(() => {
        if (attempt === terminalAttempt && !ended) setOpen(true)
        return undefined
      }, fail)
      if (ended) {
        session.close()
        return
      }
      session.resize(100, 24)
      setTerminal({ session, output, open })
    } catch {
      fail()
    }
  }
  return (
    <>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-6">
        <div class="flex min-w-0 flex-col gap-0.5 sm:w-56 sm:shrink-0">
          <div class="flex items-baseline gap-2">
            <h3 class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{props.agent.label}</h3>
            <span class="shrink-0 text-xs text-ink-subtle">{props.status}</span>
            <LiveStatus message={signInLine(props.agent.label, props.status)} />
          </div>
          <p class="text-xs/5 text-ink-muted">{accountBlurb(props.agent.label)}</p>
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-2 sm:items-end">
          <Show when={!lost() && !busy() && canConnect()}>
            <Show
              when={methods().length > 0}
              fallback={<p class="text-xs/5 text-ink-muted">{props.agent.label} didn't offer a way to sign in from here. Ask your admin to switch it to your workspace's account.</p>}
            >
              <div class="flex flex-wrap items-center gap-2 sm:justify-end">
                <For each={methods()}>
                  {(method, index) => (
                    <Button size="sm" variant={index() === 0 ? "primary" : "secondary"} disabled={props.state?.accountAction !== undefined || (managed() && props.working)} onClick={() => start(method)}>
                      {method.name}
                    </Button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <Show when={busy() && props.prompts.length === 0 && terminal() === null}>
            <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted">
              <Spinner class="size-3.5" />
              Signing in…
            </span>
            <Show when={managed() && props.state?.busy}>
              <Button size="sm" variant="ghost" disabled={props.state?.accountAction === "account.cancel"} onClick={cancelLogin}>Cancel sign-in</Button>
            </Show>
          </Show>
        </div>
      </div>
      <Show when={managed() && !lost() && !preparing() && !props.state?.busy}>
        <ProviderAccountDetails agent={props.agent} state={props.state} working={props.working} onAction={(action) => props.onAccountAction?.(action)} />
      </Show>
      <Show when={props.state?.error}>{(error) => <ErrorNotice message={error()} />}</Show>
      <For each={props.prompts}>
        {(prompt) => {
          const code = createMemo(() => deviceCode(prompt.message))
          return (
            <Show when={code()} fallback={<LinkPrompt prompt={prompt} onAnswer={(action) => props.onAnswer(prompt.requestId, action)} />}>
              {(value) => <DeviceCodePrompt prompt={prompt} code={value()} onAnswer={(action) => props.onAnswer(prompt.requestId, action)} onCancel={managed() ? cancelLogin : undefined} cancelling={props.state?.accountAction === "account.cancel"} />}
            </Show>
          )
        }}
      </For>
      <Show when={terminal()} keyed>{(view) => <SignInTerminal view={view} />}</Show>
      <Show when={lost() && !busy()}>
        <Show
          when={confirming()}
          fallback={
            <>
              <p class="text-xs/5 text-ink-muted">This browser doesn't have your {props.agent.label} sign-in.</p>
              <div class="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" onClick={() => setConfirming(true)}>
                  Sign in again
                </Button>
              </div>
            </>
          }
        >
          <p class="text-xs/5 text-ink-muted">
            This browser gets a new key, {props.agent.label} signs in again from scratch, the agent's own conversation history is deleted, and other browsers are signed out. Tasks already saved by Loftbox and session backups remain.
          </p>
          <div
            ref={(element) => {
              queueMicrotask(() => element.querySelector<HTMLButtonElement>("button")?.focus())
            }}
            class="flex flex-wrap items-center gap-2"
          >
            <Button size="sm" variant="danger" onClick={resetVault}>
              Reset and sign in
            </Button>
            <Button size="sm" variant="ghost" onClick={cancelReset}>
              Cancel
            </Button>
          </div>
        </Show>
      </Show>
    </>
  )
}
