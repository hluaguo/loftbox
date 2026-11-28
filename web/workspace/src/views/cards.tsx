import type { ToolCall } from "@agentclientprotocol/sdk"
import type { Connector } from "@loftbox/shared/api"
import { useSubscription } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/solid/popover"
import { Radio, RadioGroup } from "@ui-sdk/solid/radio"
import { Textarea } from "@ui-sdk/solid/textarea"
import type { JSX } from "@solidjs/web"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { useLoftd } from "../loftd-context.ts"

export type QuestionOption = { readonly label: string; readonly description?: string; readonly recommended?: boolean }

export type QuestionSpec = {
  readonly id: string
  readonly prompt: string
  readonly options: readonly QuestionOption[]
  readonly allowFreeText?: boolean
}

export type QuestionCardData = {
  readonly id: string
  readonly header?: string
  readonly questions: readonly QuestionSpec[]
}

export type Card =
  | { readonly kind: "connect"; readonly connector: string }
  | { readonly kind: "handoff"; readonly reason: string }
  | { readonly kind: "question"; readonly data: QuestionCardData }

const SKIP_TEXT = "Skipped this question."

function stringField(value: object, key: string): string | null {
  const field = Reflect.get(value, key)
  return typeof field === "string" ? field : null
}

function parseOption(value: unknown): QuestionOption | null {
  if (typeof value !== "object" || value === null) return null
  const label = stringField(value, "label")
  if (label === null) return null
  const description = stringField(value, "description")
  return { label, description: description ?? undefined, recommended: Reflect.get(value, "recommended") === true }
}

function parseQuestion(value: unknown): QuestionSpec | null {
  if (typeof value !== "object" || value === null) return null
  const id = stringField(value, "id")
  const prompt = stringField(value, "prompt")
  const options = Reflect.get(value, "options")
  if (id === null || prompt === null || !Array.isArray(options)) return null
  const parsed = options.map(parseOption).filter((option): option is QuestionOption => option !== null)
  return { id, prompt, options: parsed, allowFreeText: Reflect.get(value, "allowFreeText") === true }
}

function parseQuestionCard(value: unknown): QuestionCardData | null {
  if (typeof value !== "object" || value === null) return null
  const id = stringField(value, "id")
  const questions = Reflect.get(value, "questions")
  if (id === null || !Array.isArray(questions)) return null
  const parsed = questions.map(parseQuestion).filter((question): question is QuestionSpec => question !== null)
  if (parsed.length === 0) return null
  const header = stringField(value, "header")
  return { id, header: header ?? undefined, questions: parsed }
}

export function cardOf(call: ToolCall): Card | null {
  const card = call["_meta"]?.["loftbox/card"]
  if (typeof card !== "object" || card === null) return null
  const kind = Reflect.get(card, "kind")
  if (kind === "connect") return { kind, connector: String(Reflect.get(card, "connector")) }
  if (kind === "handoff") return { kind, reason: String(Reflect.get(card, "reason")) }
  if (kind === "question") {
    const data = parseQuestionCard(Reflect.get(card, "data"))
    return data === null ? null : { kind, data }
  }
  return null
}

export function questionOf(call: ToolCall): QuestionCardData | null {
  const card = cardOf(call)
  return card?.kind === "question" ? card.data : null
}

export function connectorOf(call: ToolCall): string | null {
  const card = cardOf(call)
  return card?.kind === "connect" ? card.connector : null
}

export function handoffOf(call: ToolCall): string | null {
  const card = cardOf(call)
  return card?.kind === "handoff" ? card.reason : null
}

function CardShell(props: { icon: JSX.Element; title: string; children: JSX.Element; label: string; action?: JSX.Element }) {
  return (
    <section aria-label={props.label} class="flex items-start gap-3 rounded-xl border border-line bg-raised p-3">
      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-sm font-semibold text-ink-muted">{props.icon}</span>
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="text-[13px] font-medium text-ink">{props.title}</span>
        <span class="text-xs/5 text-ink-muted">{props.children}</span>
      </div>
      <Show when={props.action}>
        <div class="flex shrink-0 items-center self-center">{props.action}</div>
      </Show>
    </section>
  )
}

export function ConnectCard(props: { connector: string; agent: string; status: ToolCall["status"] }) {
  const { connectors } = useLoftd()
  const [connector, setConnector] = createSignal<Connector | null>(null)
  const refresh = () => {
    void connectors.list().then((all) => setConnector(all.find((c) => c.id === props.connector) ?? null))
  }
  useSubscription(() => {
    refresh()
    return connectors.subscribe(refresh)
  })
  const name = () => connector()?.name ?? props.connector
  const state = () => (props.status === "completed" ? "connected" : (connector()?.state ?? "available"))
  return (
    <CardShell
      label={`Connect ${name()}`}
      icon={name().charAt(0)}
      title={
        state() === "connected"
          ? `${name()} connected`
          : state() === "needs-admin" || state() === "requested"
            ? `${name()} isn't turned on for your workspace`
            : `Connect ${name()} to continue`
      }
      action={
        <Switch>
          <Match when={state() === "available"}>
            <Button size="sm" variant="primary" icon="external" onClick={() => connectors.connect(props.connector)}>
              Connect
            </Button>
          </Match>
          <Match when={state() === "connecting"}>
            <span class="inline-flex items-center gap-1.5 text-xs text-ink-muted">
              <Spinner class="size-3.5" />
              Signing in…
            </span>
          </Match>
          <Match when={state() === "needs-admin"}>
            <Button size="sm" variant="secondary" onClick={() => connectors.requestAccess(props.connector)}>
              Ask admin
            </Button>
          </Match>
          <Match when={state() === "requested"}>
            <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
              <Icon name="check" class="size-3.5" />
              Asked
            </span>
          </Match>
          <Match when={state() === "connected"}>
            <Icon name="check" class="size-4 text-success" />
          </Match>
        </Switch>
      }
    >
      <Switch fallback={`${props.agent} needs your ${name()} account. You sign in with ${name()}; ${props.agent} never sees your password.`}>
        <Match when={state() === "connecting"}>Finish signing in in the new browser tab. {props.agent} continues by itself.</Match>
        <Match when={state() === "connected"}>{props.status === "completed" ? `${props.agent} is using it for this task.` : `${props.agent} is continuing.`}</Match>
        <Match when={state() === "needs-admin"}>Your admin decides which apps your workspace can use.</Match>
        <Match when={state() === "requested"}>Your admin has been asked. You can keep working on something else.</Match>
      </Switch>
    </CardShell>
  )
}

export function HandoffCard(props: { reason: string; agent: string; status: ToolCall["status"]; control: boolean; onTakeControl: () => void }) {
  const done = () => props.status === "completed"
  return (
    <CardShell
      label="Your turn on the desktop"
      icon={<Icon name="hand" />}
      title={done() ? "You handed the desktop back" : props.control ? "You're using the desktop" : "Your turn on the desktop"}
      action={
        <Show when={!done() && !props.control}>
          <Button size="sm" variant="secondary" icon="hand" onClick={() => props.onTakeControl()}>
            Take control
          </Button>
        </Show>
      }
    >
      {done()
        ? `${props.agent} is continuing.`
        : props.control
          ? `${props.reason} Hand it back when you're done.`
          : `${props.reason} ${props.agent} waits and won't see what you type.`}
    </CardShell>
  )
}

function answerText(questions: readonly QuestionSpec[], answers: readonly string[]): string {
  return questions.map((question, index) => `${question.prompt}\n${answers[index] ?? SKIP_TEXT}`).join("\n\n")
}

function answerLabel(answer: string | undefined): string {
  if (answer === undefined) return "Answered"
  if (answer === SKIP_TEXT) return "Skipped"
  return answer
}

export function QuestionCard(props: {
  data: QuestionCardData
  agent: string
  status: ToolCall["status"]
  onSubmit: (answer: string) => void
}) {
  const [step, setStep] = createSignal(0)
  const [answers, setAnswers] = createSignal<readonly string[]>([])
  const [typed, setTyped] = createSignal("")
  const [freeText, setFreeText] = createSignal(false)
  const [minimized, setMinimized] = createSignal(false)
  const [submittedAnswer, setSubmittedAnswer] = createSignal<string | null>(null)
  const [skipped, setSkipped] = createSignal(false)
  let minimizeControl: HTMLButtonElement | undefined
  let expandControl: HTMLButtonElement | undefined
  const questions = () => props.data.questions
  const total = () => questions().length
  const current = (): QuestionSpec | undefined => questions()[step()]
  const settled = () => props.status === "completed" || submittedAnswer() !== null || skipped()
  const chosen = (): string | undefined => answers()[step()]
  const withAnswer = (answer: string): readonly string[] => {
    const next = [...answers()]
    next[step()] = answer
    return next
  }
  const clearTyping = () => {
    setFreeText(false)
    setTyped("")
  }
  const settle = (finalAnswers: readonly string[]) => {
    const text = answerText(questions(), finalAnswers)
    setAnswers(finalAnswers)
    setSubmittedAnswer(text)
    props.onSubmit(text)
  }
  const advance = () => {
    if (step() < total() - 1) setStep(step() + 1)
    else settle(answers())
  }
  const pick = (answer: string) => {
    setAnswers(withAnswer(answer))
    clearTyping()
  }
  const skip = () => {
    const skippedAnswers = withAnswer(SKIP_TEXT)
    setAnswers(skippedAnswers)
    clearTyping()
    if (step() < total() - 1) setStep(step() + 1)
    else {
      setSkipped(true)
      settle(skippedAnswers)
    }
  }
  const pickTyped = () => {
    const value = typed().trim()
    if (value.length === 0) return
    const typedAnswers = withAnswer(value)
    setAnswers(typedAnswers)
    clearTyping()
    if (step() === total() - 1) settle(typedAnswers)
  }
  const shortcut = (event: KeyboardEvent) => {
    if (minimized() || settled()) return
    const target = event.target
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
    const index = Number.parseInt(event.key, 10)
    const option = Number.isNaN(index) ? undefined : current()?.options[index - 1]
    if (option === undefined) return
    event.preventDefault()
    pick(option.label)
  }
  return (
    <Show
      when={!settled()}
      fallback={
        <section aria-label={`Answered question from ${props.agent}`} class="flex flex-col gap-2 rounded-xl border border-line bg-raised px-4 py-3">
          <For each={questions()}>
            {(question, index) => (
              <div class="flex flex-col gap-0.5">
                <div class="flex items-start gap-2 text-[13px]/5 text-ink-muted">
                  <span class="shrink-0 text-xs font-semibold text-ink-subtle">Q</span>
                  <span class="min-w-0 break-words">{question.prompt}</span>
                </div>
                <div class="flex items-start gap-2 text-[13px]/5 text-ink">
                  <span aria-hidden="true" class="shrink-0 text-xs text-success">
                    ✓
                  </span>
                  <span class="min-w-0 break-words">{answerLabel(answers()[index()])}</span>
                </div>
              </div>
            )}
          </For>
        </section>
      }
    >
      <Show when={minimized()}>
        <div class="flex h-11 items-center gap-2 rounded-xl border border-line bg-raised px-4">
          <Icon name="chat" class="size-3.5 text-ink-subtle" />
          <span class="min-w-0 truncate text-[13px] text-ink">
            Question pending{total() > 1 ? ` · ${step() + 1} / ${total()}` : ""}
          </span>
          <IconButton
            class="ms-auto"
            icon="chevronDown"
            label="Expand question"
            size="xs"
            ref={(element) => {
              expandControl = element
              queueMicrotask(() => element.focus())
            }}
            onClick={() => {
              setMinimized(false)
              queueMicrotask(() => minimizeControl?.focus())
            }}
          />
        </div>
      </Show>
      <div class={cls(minimized() && "hidden")}>
        <section
          aria-label={props.data.header ?? `Question from ${props.agent}`}
          class="flex flex-col gap-3 rounded-xl border border-line bg-raised px-4 py-3"
        >
          <div class="flex items-center gap-2">
            <Show when={props.data.header}>{(header) => <Badge tone="outline" size="xs">{header()}</Badge>}</Show>
            <Show when={total() > 1}>
              <span class="text-xs text-ink-subtle">
                {step() + 1} / {total()}
              </span>
            </Show>
            <IconButton
              class="ms-auto"
              icon="chevronDown"
              label="Minimize question"
              size="xs"
              ref={(element) => {
                minimizeControl = element
              }}
              onClick={() => setMinimized(true)}
            />
          </div>
          <Show when={current()}>
            {(question) => (
              <>
                <p class="text-[13px]/5 text-ink">{question().prompt}</p>
                <div class="flex flex-col rounded-xl border border-line p-1">
                  <RadioGroup
                    aria-label="Answer choices"
                    value={chosen() ?? null}
                    onValueChange={(next) => {
                      if (typeof next === "string") pick(next)
                    }}
                    class="flex flex-col"
                  >
                    <For each={question().options}>
                      {(option, index) => (
                        <Radio
                          value={option.label}
                          onKeyDown={shortcut}
                          class="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-hover data-checked:bg-hover motion-reduce:transition-none"
                        >
                          <span class="grid size-5 shrink-0 place-items-center rounded-full bg-chip text-xs font-medium text-ink-muted">
                            {index() + 1}
                          </span>
                          <span class="flex min-w-0 flex-col">
                            <span class="flex min-w-0 items-center gap-1.5 text-[13px]/5 text-ink">
                              <span class="min-w-0 break-words">{option.label}</span>
                              <Show when={option.recommended}>
                                <Badge tone="accent" size="xs">
                                  Suggested
                                </Badge>
                              </Show>
                            </span>
                            <Show when={option.description}>{(description) => <span class="text-xs text-ink-muted">{description()}</span>}</Show>
                          </span>
                        </Radio>
                      )}
                    </For>
                  </RadioGroup>
                  <Show
                    when={freeText()}
                    fallback={
                      <BaseButton
                        onClick={() => setFreeText(true)}
                        class="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-[13px] text-ink-muted transition-colors hover:bg-hover motion-reduce:transition-none"
                      >
                        <Icon name="pencil" class="size-3.5" />
                        Type something else…
                      </BaseButton>
                    }
                  >
                    <div class="flex items-center gap-2 px-2 py-1.5">
                      <Icon name="pencil" class="size-3.5 text-ink-subtle" />
                      <Textarea
                        aria-label="Type something else"
                        autofocus
                        rows={1}
                        value={typed()}
                        onValueChange={(value) => setTyped(value)}
                        onKeyDown={(event: KeyboardEvent) => {
                          if (event.key === "Escape") {
                            event.preventDefault()
                            setFreeText(false)
                            return
                          }
                          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                            event.preventDefault()
                            pickTyped()
                          }
                        }}
                        placeholder="Type something else…"
                        class="min-w-0 flex-1 resize-none bg-transparent text-[13px]/5 text-ink outline-none placeholder:text-ink-subtle"
                      />
                    </div>
                  </Show>
                </div>
              </>
            )}
          </Show>
          <div class="flex items-center gap-2">
            <Show when={step() > 0}>
              <Button size="sm" variant="ghost" onClick={() => setStep(step() - 1)}>
                Back
              </Button>
            </Show>
            <Button size="sm" variant="ghost" class="ms-auto" onClick={skip}>
              Skip
            </Button>
            <Button size="sm" variant="primary" disabled={!chosen()} onClick={advance}>
              {step() < total() - 1 ? "Next" : "Send answer"}
            </Button>
          </div>
        </section>
      </div>
    </Show>
  )
}

export function ScopePopover() {
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Your workspace only"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
      >
        <Icon name="folder" class="size-3.5" />
        Your workspace only
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={6} class="w-80 rounded-xl border border-line bg-raised p-4 text-ink shadow-pop">
        <PopoverTitle class="text-sm font-semibold">Your workspace only</PopoverTitle>
        <ul class="mt-2 flex flex-col gap-2 text-xs/5 text-ink-muted">
          <li>Works only inside your workspace files — never your own computer or other people's workspaces.</li>
          <li>
            Tasks in this workspace share your files (<span class="text-ink">Your files</span>).
          </li>
          <li>Reaches tools in order: connected apps first, workspace browser next, desktop last.</li>
        </ul>
      </PopoverContent>
    </Popover>
  )
}

const TOOL_NAMES: Record<string, string> = {
  web_search: "Web search",
  web_fetch: "Web page reading",
  code_execution: "Running code on the provider",
  file_search: "Provider file search",
  remote_mcp: "Remote apps through the provider",
  mcp_servers: "Remote apps through the provider",
}

export type Blocked = { readonly id: string; readonly title: string; readonly description: string; readonly askable: boolean }

export function blockedBy(message: string): Blocked | null {
  const tool = /\b(web_search|web_fetch|code_execution|file_search|remote_mcp|mcp_servers)\b.*not allowed/.exec(message)?.[1]
  if (tool) {
    return {
      id: `tool:${tool}`,
      title: `${TOOL_NAMES[tool] ?? tool} isn't turned on for your workspace`,
      description: "Your admin decides which tools your workspace can use. You can ask for it, or tell the agent to do it another way.",
      askable: true,
    }
  }
  if (/loftbox_budget/.test(message)) {
    const reset = /resets? (?:at|on) ([^.]+)/.exec(message)?.[1]
    return {
      id: "budget",
      title: "Spending limit reached",
      description: reset ? `Work resumes ${reset}. Your admin can raise the limit sooner.` : "Your admin can raise the limit.",
      askable: true,
    }
  }
  return null
}

export function BlockedNotice(props: { blocked: Blocked; details: string }) {
  const { connectors } = useLoftd()
  const [asked, setAsked] = createSignal(false)
  return (
    <ErrorNotice
      message={props.blocked.title}
      description={props.blocked.description}
      details={props.details}
      actions={
        <Show when={props.blocked.askable}>
          <Show
            when={!asked()}
            fallback={
              <span class="inline-flex items-center gap-1 text-xs text-ink-muted">
                <Icon name="check" class="size-3.5" />
                Asked your admin
              </span>
            }
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setAsked(true)
                void connectors.requestAccess(props.blocked.id)
              }}
            >
              Ask admin
            </Button>
          </Show>
        </Show>
      }
    />
  )
}

export function LimitNotice(props: { line: string; details?: string; onTryAgain?: () => void }) {
  const [open, setOpen] = createSignal(false)
  return (
    <section role="status" class="flex items-start gap-2.5 rounded-xl border border-line bg-warning-soft p-3">
      <Icon name="info" class="mt-0.5 text-warning" />
      <div class="min-w-0 flex-1">
        <div class="text-[13px]/5 break-words text-ink">{props.line}</div>
        <Show when={props.onTryAgain || props.details}>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <Show when={props.onTryAgain}>
              {(retry) => (
                <Button size="sm" variant="secondary" icon="refresh" onClick={() => retry()()}>
                  Try again
                </Button>
              )}
            </Show>
            <Show when={props.details}>
              {(details) => (
                <Collapsible open={open()} onOpenChange={setOpen} class="contents">
                  <CollapsibleTrigger class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium select-none">
                    <Icon name="chevronRight" class={cls("size-3.5 transition-transform duration-150 motion-reduce:transition-none", open() && "rotate-90")} />
                    {open() ? "Hide details" : "Details"}
                  </CollapsibleTrigger>
                  <CollapsiblePanel class="w-full basis-full pt-1">
                    <pre class="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap text-ink-muted">
                      {details()}
                    </pre>
                  </CollapsiblePanel>
                </Collapsible>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </section>
  )
}
