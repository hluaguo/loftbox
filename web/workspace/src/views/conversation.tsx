import type { AvailableCommand, PermissionOption, PlanEntry, SessionConfigOption, ToolCallContent } from "@agentclientprotocol/sdk"
import { HttpError, type FilesApi } from "@loftbox/shared/api"
import { useDocumentEvent, useStickToBottom, useSubscription, useTimeout } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { useClipboard } from "@loftbox/shared/ui/clipboard"
import { cls } from "@loftbox/shared/ui/cls"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { ActionMenu, type MenuAction } from "@loftbox/shared/ui/menu"
import { type Choice, ChoiceSelect } from "@loftbox/shared/ui/select"
import { LiveStatus } from "@loftbox/shared/ui/status"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible"
import { FileInput, FileInputDropzone, FileInputTrigger } from "@ui-sdk/solid/file-input"
import { Input } from "@ui-sdk/solid/input"
import { Textarea } from "@ui-sdk/solid/textarea"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { JSX } from "@solidjs/web"
import { useLoftd } from "../loftd-context.ts"
import { changedInReply, type Prompt, type QueuedPrompt, type SessionUsage, type SessionView, type TimelineItem, unknownLine } from "../state/workspace.ts"
import { DiffPreview, stepAction, type WorkItem, WorkBlock } from "./activity.tsx"
import { connectedTool, fileFormat, fileName, toolCommand } from "./format.ts"
import { BlockedNotice, blockedBy, cardOf, HandoffCard, handoffOf, LimitNotice, QuestionCard, questionOf, ScopePopover } from "./cards.tsx"
import { RichText } from "./rich-text.tsx"
import { connectorPrompt, type Connector, withPrompt } from "../state/connectors.ts"
import { SKILL_PREFIX, skillIn, skillName, skillTitle, type ConnectorMenu, ToolsMenu, withoutSkill } from "./tools-menu.tsx"

type FindMatch = { readonly element: HTMLElement }

function softKeyboard(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches
}

function clearFindMark(): void {
  for (const element of document.querySelectorAll("[data-find-hit]")) element.removeAttribute("data-find-hit")
}

function markFind(list: readonly FindMatch[], index: number): void {
  clearFindMark()
  const match = list[index]
  if (!match) return
  match.element.setAttribute("data-find-hit", "")
  match.element.scrollIntoView({ block: "center" })
}

function findMatches(root: HTMLElement | undefined, raw: string): readonly FindMatch[] {
  const needle = raw.trim().toLowerCase()
  if (!root || needle.length === 0) return []
  const seen = new Set<HTMLElement>()
  const found: FindMatch[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node.nodeValue ?? "").toLowerCase().includes(needle)) continue
    const element = node.parentElement
    if (!element || seen.has(element)) continue
    seen.add(element)
    found.push({ element })
  }
  return found
}

type Block =
  | { readonly kind: "item"; readonly key: string; readonly item: TimelineItem }
  | { readonly kind: "work"; readonly key: string; readonly items: WorkItem[]; readonly startedAt: number }
  | { readonly kind: "files"; readonly key: string; readonly paths: readonly string[]; readonly partial: boolean }

type Segment =
  | { readonly kind: "user"; readonly key: string; readonly item: Extract<TimelineItem, { kind: "user" }> }
  | { readonly kind: "turn"; readonly key: string; readonly blocks: Block[] }

export type QuoteRef = { readonly text: string; readonly source?: string }

export type Draft = { readonly text: string; readonly attachments: readonly string[]; readonly quotes?: readonly QuoteRef[] }

export const emptyDraft: Draft = { text: "", attachments: [], quotes: [] }

export function excerptOf(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

function quoteLines(quote: QuoteRef): string {
  const body = quote.text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n")
  return quote.source ? `${body}\n> — source: ${quote.source}` : body
}

export function encodePromptWithQuotes(text: string, quotes?: readonly QuoteRef[]): string {
  const blocks = (quotes ?? []).map(quoteLines)
  const body = text.trim()
  return [...blocks, ...(body.length > 0 ? [body] : [])].join("\n\n")
}

export type ParsedUserText = { readonly quotes: readonly QuoteRef[]; readonly body: string }

const SOURCE_PREFIX = "— source: "

export function parseUserText(value: string): ParsedUserText {
  const lines = value.split("\n")
  const quotes: QuoteRef[] = []
  let index = 0
  while (index < lines.length && (lines[index] ?? "").startsWith(">")) {
    const body: string[] = []
    let source: string | undefined
    while (index < lines.length && (lines[index] ?? "").startsWith(">")) {
      const line = (lines[index] ?? "").replace(/^> ?/, "")
      if (line.startsWith(SOURCE_PREFIX)) source = line.slice(SOURCE_PREFIX.length).trim()
      else body.push(line)
      index += 1
    }
    if (index < lines.length && (lines[index] ?? "").trim().length === 0) index += 1
    const text = body.join("\n").trim()
    if (text.length > 0) quotes.push({ text, source })
  }
  return { quotes, body: lines.slice(index).join("\n") }
}

export function toBlocks(items: readonly TimelineItem[]): Block[] {
  const blocks: Block[] = []
  let turnWork: WorkItem[] = []
  let boundary: number | null = null
  const closeTurn = () => {
    const changed = changedInReply(turnWork)
    if (changed.files.length > 0 || changed.partial) blocks.push({ kind: "files", key: `files-${turnWork[0]?.key ?? "turn"}`, paths: changed.files, partial: changed.partial })
    turnWork = []
  }
  for (const item of items) {
    if (item.kind === "user") closeTurn()
    if ((item.kind === "tool" && !cardOf(item.call)) || item.kind === "thought") {
      turnWork.push(item)
      const last = blocks.at(-1)
      if (last && last.kind === "work") last.items.push(item)
      else blocks.push({ kind: "work", key: item.key, items: [item], startedAt: boundary ?? item.at })
    } else {
      blocks.push({ kind: "item", key: item.key, item })
      boundary = item.at
    }
  }
  closeTurn()
  return blocks
}

export function toSegments(blocks: readonly Block[]): Segment[] {
  const segments: Segment[] = []
  for (const block of blocks) {
    if (block.kind === "item" && block.item.kind === "user") {
      segments.push({ kind: "user", key: block.key, item: block.item })
      continue
    }
    const last = segments.at(-1)
    if (last && last.kind === "turn") last.blocks.push(block)
    else segments.push({ kind: "turn", key: `turn-${block.key}`, blocks: [block] })
  }
  return segments
}

function errorText(item: TimelineItem): string {
  return item.kind === "error" ? item.message : ""
}

function only<K extends TimelineItem["kind"]>(item: TimelineItem, kind: K): Extract<TimelineItem, { kind: K }> | false {
  return item.kind === kind ? (item as Extract<TimelineItem, { kind: K }>) : false
}

function blockOf<K extends Block["kind"]>(block: Block, kind: K): Extract<Block, { kind: K }> | false {
  return block.kind === kind ? (block as Extract<Block, { kind: K }>) : false
}

function segmentOf<K extends Segment["kind"]>(segment: Segment, kind: K): Extract<Segment, { kind: K }> | false {
  return segment.kind === kind ? (segment as Extract<Segment, { kind: K }>) : false
}

function itemOf(block: Block): TimelineItem | false {
  return block.kind === "item" && block.item
}

function replyText(blocks: readonly Block[]): string {
  return blocks
    .flatMap((block) => (block.kind === "item" && block.item.kind === "agent" ? [block.item.text.trim()] : []))
    .join("\n\n")
}

function FileChip(props: { path: string; onRemove?: () => void }) {
  return (
    <li class="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg bg-chip ps-2 pe-0.5 text-xs text-ink">
      <Icon name="file" class="size-3.5 text-ink-subtle" />
      <span class="min-w-0 truncate">{fileName(props.path)}</span>
      <Show when={props.onRemove} fallback={<span class="w-1.5" />}>
        {(remove) => <IconButton icon="close" label={`Remove ${fileName(props.path)}`} size="xs" onClick={() => remove()()} />}
      </Show>
    </li>
  )
}

function QuoteChip(props: { quote: QuoteRef; onRemove: () => void }) {
  return (
    <li class="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg bg-chip ps-2 pe-0.5 text-xs text-ink">
      <Icon name="chat" class="size-3.5 text-ink-subtle" />
      <span class="min-w-0 truncate">{excerptOf(props.quote.text, 60)}</span>
      <Show when={props.quote.source}>{(source) => <span class="shrink-0 text-ink-subtle">· {source()}</span>}</Show>
      <IconButton icon="close" label="Remove quote" size="xs" onClick={() => props.onRemove()} />
    </li>
  )
}

const LONG_LINES = 14
const LONG_CHARS = 900

export function UserMessage(props: { item: Extract<TimelineItem, { kind: "user" }> }) {
  const [expanded, setExpanded] = createSignal(false)
  const parsed = () => parseUserText(props.item.text)
  const body = () => {
    const text = parsed().body
    return skillName(props.item.text) ? text.replace(SKILL_PREFIX, "") : text
  }
  const long = () => body().split("\n").length > LONG_LINES || body().length > LONG_CHARS
  const clamped = () => long() && !expanded()
  return (
    <div class="ms-auto flex max-w-[80%] flex-col items-end gap-1.5">
      <Show when={props.item.attachments.length > 0}>
        <ul aria-label="Attached files" class="flex flex-wrap justify-end gap-1.5">
          <For each={props.item.attachments}>{(path) => <FileChip path={path} />}</For>
        </ul>
      </Show>
      <Show when={parsed().quotes.length > 0}>
        <ul aria-label="Quoted excerpts" class="flex w-full flex-col gap-1">
          <For each={parsed().quotes}>
            {(quote) => (
              <li class="rounded-lg border-s-2 border-line bg-sunken px-2.5 py-1 text-xs/5 text-ink-muted">
                <span class="block whitespace-pre-wrap">{excerptOf(quote.text, 240)}</span>
                <Show when={quote.source}>{(source) => <span class="mt-0.5 block text-ink-subtle">— {source()}</span>}</Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={body().trim()}>
        <div
          class={cls(
            "rounded-2xl bg-chip px-4 py-2 text-sm/6 whitespace-pre-wrap text-ink",
            clamped() && "max-h-60 overflow-hidden",
          )}
        >
          <Show when={skillName(props.item.text)}>
            {(name) => (
              <span class="me-1.5 inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 align-[1px] text-xs font-medium text-accent-ink">
                <Icon name="book" class="size-3" />
                {skillTitle(name())}
              </span>
            )}
          </Show>
          {body()}
        </div>
        <Show when={long()}>
          <Button size="xs" variant="ghost" onClick={() => setExpanded(!expanded())}>
            {expanded() ? "Show less" : "Show more"}
          </Button>
        </Show>
      </Show>
    </div>
  )
}

function Deliverables(props: { paths: readonly string[]; partial: boolean; onOpen: (path: string) => void }) {
  const { files } = useLoftd()
  const [all, setAll] = createSignal(false)
  const shown = () => (all() ? props.paths : props.paths.slice(0, 3))
  const heading = () =>
    props.paths.length === 1 ? "File from this reply" : props.paths.length > 1 ? `${props.paths.length} files from this reply` : "Changed in this reply"
  return (
    <section aria-label={heading()} class="flex flex-col gap-2">
      <h2 class="text-xs text-ink-subtle">{heading()}</h2>
      <Show when={props.paths.length > 0}>
        <ul class="flex flex-col rounded-xl border border-line p-1">
          <For each={shown()}>
            {(path) => (
              <li class="group flex items-center gap-1 rounded-lg pe-1.5 transition-colors hover:bg-hover motion-reduce:transition-none">
                <BaseButton
                  aria-label={`Open ${path}`}
                  onClick={() => props.onOpen(path)}
                  class="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 text-start"
                >
                  <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-chip text-[10px] font-semibold tracking-wide text-ink-muted">
                    {fileFormat(path).tag}
                  </span>
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate text-sm font-medium text-ink">{fileName(path)}</span>
                    <span class="truncate text-xs text-ink-muted">
                      {fileFormat(path).kind} · {path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Saved to your files"}
                    </span>
                  </span>
                </BaseButton>
                <a
                  href={files.downloadUrl(path)}
                  download={fileName(path)}
                  aria-label={`Download ${path}`}
                  class="ui-button-frame ui-btn-ghost grid size-7 shrink-0 place-items-center rounded-lg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <Icon name="download" />
                </a>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.paths.length > 3}>
        <Button size="xs" variant="ghost" class="-ms-2 w-fit" onClick={() => setAll(!all())}>
          {all() ? "Show less" : `Show ${props.paths.length - 3} more`}
        </Button>
      </Show>
      <Show when={props.partial}>
        <p class="text-xs text-ink-muted">Some files changed in this reply may not be listed here.</p>
      </Show>
    </section>
  )
}

const INLINE_OPTIONS = 3

function firstOption(options: readonly PermissionOption[], kinds: readonly PermissionOption["kind"][]): PermissionOption | undefined {
  for (const kind of kinds) {
    const found = options.find((option) => option.kind === kind)
    if (found) return found
  }
  return undefined
}

const optionPill: Record<PermissionOption["kind"], string> = {
  allow_once: "ui-btn-primary",
  allow_always: "ui-btn-secondary",
  reject_once: "ui-btn-ghost",
  reject_always: "ui-btn-ghost",
}

const designedAlways: Partial<Record<PermissionOption["kind"], string>> = {
  allow_always: "Always allow in this task",
  reject_always: "Always deny in this task",
}

const genericNames = new Set(["always allow", "always deny", "never allow"])

export function permissionLabel(option: PermissionOption): string {
  const designed = designedAlways[option.kind]
  return designed && genericNames.has(option.name.trim().toLowerCase()) ? designed : option.name
}

export function PermissionCard(props: {
  item: Extract<TimelineItem, { kind: "permission" }>
  agent: string
  onAnswer: (optionId: string) => void
}) {
  const [collapsed, setCollapsed] = createSignal(false)
  let reopening = false
  const [compact, setCompact] = createSignal(false)
  let observer: ResizeObserver | undefined
  useSubscription(() => () => observer?.disconnect())
  const observeCard = (element: HTMLElement) => {
    observer?.disconnect()
    observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      if (width > 0) setCompact(width < 420)
    })
    observer.observe(element)
  }
  const answered = () => props.item.options.find((o) => o.optionId === props.item.answer)
  const settled = () => Boolean(answered()) || props.item.closed !== null
  const allowed = () => (answered() ? Boolean(answered()?.kind.startsWith("allow")) : props.item.closed === "allowed")
  const declined = () => (answered() ? !allowed() : props.item.closed === "declined")
  const outcome = () => {
    if (answered()) return allowed() ? "You allowed" : "You declined"
    if (props.item.closed === "allowed") return "Allowed"
    if (props.item.closed === "declined") return "Not allowed"
    return "No answer needed anymore"
  }
  const command = () => toolCommand(props.item.toolCall)
  const connected = () => connectedTool(props.item.toolCall)
  const officeWrite = () => connected()?.server === "loft-office" && props.item.toolCall.kind === "edit"
  const connectedAction = () => {
    const value = connected()
    return value && !officeWrite() ? `use ${props.item.toolCall.title}` : null
  }
  const connectedArgs = () => {
    const value = connected()
    return value && !officeWrite() ? JSON.stringify(value.args, null, 2) : null
  }
  const action = () => stepAction(props.item.toolCall)?.[0]
  const headlineAction = () =>
    command() === null ? (connectedAction() ?? action() ?? props.item.toolCall.title?.replace(/^./, (c) => c.toLowerCase())) : "run a command"
  const settledAction = () => {
    const line = command()
    return line === null ? (connectedAction() ?? action() ?? props.item.toolCall.title) : `run \`${line}\``
  }
  const settledText = () =>
    declined()
      ? `You declined: ${settledAction()} — ${props.agent} will try another way or ask you.`
      : `${outcome()}: ${settledAction()}`
  const scope = () => {
    const path = props.item.toolCall.locations?.[0]?.path
    return path === diff()?.path ? undefined : path
  }
  const overflowOptions = () => props.item.options.length > INLINE_OPTIONS || (compact() && props.item.options.length > 2)
  const inlineOptions = (): readonly PermissionOption[] => {
    if (!overflowOptions()) return props.item.options
    return [firstOption(props.item.options, ["allow_once", "allow_always"]), firstOption(props.item.options, ["reject_once", "reject_always"])].filter(
      (option): option is PermissionOption => option !== undefined,
    )
  }
  const menuItems = (): readonly MenuAction[] => {
    if (!overflowOptions()) return []
    const shown = new Set(inlineOptions().map((option) => option.optionId))
    return props.item.options
      .filter((option) => !shown.has(option.optionId))
      .map((option) => ({ value: option.optionId, label: permissionLabel(option) }))
  }
  const diff = () =>
    props.item.toolCall.content?.find((c): c is Extract<ToolCallContent, { type: "diff" }> => c.type === "diff")
  return (
    <Show
      when={!settled()}
      fallback={
        <div class="flex items-center gap-2 text-[13px] text-ink-muted">
          <Icon name={allowed() ? "check" : "close"} class={cls("size-3.5", allowed() ? "text-success" : "text-ink-subtle")} />
          <span class="min-w-0 break-words">{settledText()}</span>
        </div>
      }
    >
      <Show
        when={!collapsed()}
        fallback={
          <div class="flex h-11 items-center gap-2 rounded-2xl border border-edge bg-raised px-4 shadow-card">
            <Icon name="hand" class="size-3.5 text-accent" />
            <span class="min-w-0 truncate text-[13px] text-ink">Approval needed</span>
            <Button
              size="xs"
              variant="ghost"
              class="ms-auto"
              ref={(element) => queueMicrotask(() => element.focus())}
              onClick={() => {
                reopening = true
                setCollapsed(false)
              }}
            >
              Show
            </Button>
          </div>
        }
      >
        <section ref={observeCard} aria-label="Approval needed" class="ui-enter flex flex-col gap-3 rounded-2xl border border-edge border-t-accent bg-raised p-4 shadow-card">
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-xs font-medium text-accent-ink">Waiting for your approval</span>
            <span class="text-sm font-medium text-ink">
              {props.agent} would like to {headlineAction()}
            </span>
            <span class="text-xs text-ink-muted">Nothing changes until you choose. You can also type below to say what to do instead.</span>
          </div>
          <Show when={command()}>
            {(line) => (
              <pre class="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap break-words text-ink">
                {line()}
              </pre>
            )}
          </Show>
          <Show when={connectedArgs()}>
            {(details) => (
              <div class="flex flex-col gap-1">
                <span class="text-xs text-ink-muted">Action details</span>
                <pre class="max-h-40 overflow-auto rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap break-words text-ink">{details()}</pre>
              </div>
            )}
          </Show>
          <Show when={officeWrite()}>
            <p class="text-xs text-ink-muted">{connected()?.args["overwrite"] === true ? "Replace the existing file if it exists." : "Create a new file without replacing an existing one."}</p>
          </Show>
          <Show when={scope()}>
            {(path) => (
              <div class="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg border border-line bg-sunken px-2 py-1 text-xs text-ink-muted">
                <Icon name="folder" class="size-3.5 text-ink-subtle" />
                <span class="shrink-0">Your files</span>
                <span aria-hidden="true" class="shrink-0 text-ink-subtle">
                  /
                </span>
                <span class="min-w-0 truncate text-ink">{path()}</span>
              </div>
            )}
          </Show>
          <Show when={diff()}>{(d) => <DiffPreview path={d().path} newText={d().newText} oldText={d().oldText} />}</Show>
          <div class="flex flex-wrap justify-end gap-2">
            <For each={inlineOptions()}>
              {(option, index) => (
                <BaseButton
                  title={option.kind === "allow_always" ? "Allows this action for the rest of this task" : undefined}
                  ref={(element) => {
                    if (index() !== 0 || !reopening) return
                    reopening = false
                    queueMicrotask(() => element.focus())
                  }}
                  onClick={() => props.onAnswer(option.optionId)}
                  onKeyDown={(event: KeyboardEvent) => {
                    if (event.key !== "Escape") return
                    event.preventDefault()
                    setCollapsed(true)
                  }}
                  class={cls(
                    "ui-button-frame inline-flex h-7 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium select-none",
                    optionPill[option.kind],
                  )}
                >
                  {permissionLabel(option)}
                </BaseButton>
              )}
            </For>
            <Show when={overflowOptions()}>
              <ActionMenu
                label="More approval options"
                items={menuItems()}
                onAction={(value) => props.onAnswer(value)}
                trigger={
                  <span class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium select-none">
                    <Icon name="more" class="size-3.5" />
                    More
                  </span>
                }
                triggerClass="inline-flex"
              />
            </Show>
          </div>
        </section>
      </Show>
    </Show>
  )
}

function ReplyActions(props: { text: string }) {
  const clipboard = useClipboard()
  const [copied, setCopied] = createSignal(false)
  const [note, setNote] = createSignal("")
  const later = useTimeout()
  const copy = async () => {
    try {
      await clipboard.writeText(props.text)
      setCopied(true)
      setNote("Copied.")
      later(() => {
        setCopied(false)
        setNote("")
      }, 1500)
    } catch (error) {
      void error
      setNote("Couldn't copy.")
    }
  }
  return (
    <div class="flex items-center gap-0.5">
      <IconButton
        icon={copied() ? "check" : "copy"}
        label={copied() ? "Copied" : "Copy reply"}
        size="xs"
        class={copied() ? "ui-icon-pop" : undefined}
        onClick={() => void copy()}
      />
      <LiveStatus message={note()} />
    </div>
  )
}

function Turn(props: {
  blocks: readonly Block[]
  agent: string
  live: boolean
  last: boolean
  onAnswer: (requestId: string, optionId: string) => void
  onAnswerQuestion: (text: string) => unknown
  canAnswerQuestion: boolean
  onOpenFile: (path: string) => void
  onRetry: () => void
  onContinue?: () => void
  onWatch: () => void
  control: boolean
  onTakeControl: () => void
}) {
  const text = () => replyText(props.blocks)
  const hasPendingDecision = () =>
    props.blocks.some((block) => {
      if (block.kind !== "item") return false
      if (block.item.kind === "permission") return block.item.answer === null && block.item.closed === null
      if (block.item.kind === "tool") {
        return questionOf(block.item.call) !== null && block.item.call.status !== "completed" && block.item.call.status !== "failed"
      }
      return false
    })
  const stoppedEarly = (at: number) =>
    props.blocks
      .slice(0, at)
      .some((block) => block.kind === "item" && block.item.kind === "agent" && block.item.text.trim().length > 0)
  const canContinue = () => props.onContinue !== undefined && props.blocks.some((block) => block.kind === "work")
  return (
    <div class={cls("group/turn flex min-w-0 flex-col gap-3", props.live && "ui-enter")} data-turn-prose="true">
      <For each={props.blocks} keyed={(block) => block.key}>
        {(block, index) => (
          <Switch>
            <Match when={blockOf(block(), "work")}>
              {(work) => (
                <WorkBlock
                  items={work().items}
                  agent={props.agent}
                  startedAt={work().startedAt}
                  live={props.live && index() === props.blocks.length - 1}
                  waiting={props.live && hasPendingDecision()}
                  onWatch={props.onWatch}
                />
              )}
            </Match>
            <Match when={blockOf(block(), "files")}>
              {(files) => <Deliverables paths={files().paths} partial={files().partial} onOpen={props.onOpenFile} />}
            </Match>
            <Match when={itemOf(block())}>
              {(item) => (
                <Switch>
                  <Match when={only(item(), "agent")}>{(agent) => <RichText source={agent().text} />}</Match>
                  <Match when={only(item(), "permission")}>
                    {(permission) => (
                      <PermissionCard
                        item={permission()}
                        agent={props.agent}
                        onAnswer={(optionId) => props.onAnswer(permission().requestId, optionId)}
                      />
                    )}
                  </Match>
                  <Match when={item().kind === "stopped"}>
                    <div class="text-xs text-ink-subtle">You stopped this reply.</div>
                  </Match>
                  <Match when={only(item(), "tool")}>
                    {(tool) => (
                      <Switch>
                        <Match when={questionOf(tool().call)}>
                          {(data) => (
                            <QuestionCard data={data()} agent={props.agent} status={tool().call.status} canSubmit={props.canAnswerQuestion} onSubmit={props.onAnswerQuestion} />
                          )}
                        </Match>
                        <Match when={handoffOf(tool().call)}>
                          {(reason) => (
                            <HandoffCard
                              reason={reason()}
                              agent={props.agent}
                              status={tool().call.status}
                              control={props.control}
                              onTakeControl={props.onTakeControl}
                            />
                          )}
                        </Match>
                      </Switch>
                    )}
                  </Match>
                  <Match when={only(item(), "limit")}>
                    {(limit) => (
                      <LimitNotice
                        line={limit().line}
                        details={limit().details.length > 0 ? limit().details : undefined}
                        onTryAgain={props.last && !props.live ? () => props.onRetry() : undefined}
                      />
                    )}
                  </Match>
                  <Match when={blockedBy(errorText(item()))}>
                    {(blocked) => <BlockedNotice blocked={blocked()} details={errorText(item())} />}
                  </Match>
                  <Match when={only(item(), "error")}>
                    {(error) => (
                      <div class="flex flex-col gap-2">
                        <Show when={stoppedEarly(index())}>
                          <p class="text-xs text-ink-subtle">This reply stopped early</p>
                        </Show>
                        <ErrorNotice
                          message={error().message}
                          actions={
                            <Show when={props.last && !props.live}>
                              <Show
                                when={canContinue()}
                                fallback={
                                  <Button size="sm" variant="secondary" icon="refresh" onClick={() => props.onRetry()}>
                                    Send again
                                  </Button>
                                }
                              >
                                <Button size="sm" variant="secondary" icon="chevronRight" onClick={() => props.onContinue?.()}>
                                  Continue task
                                </Button>
                              </Show>
                            </Show>
                          }
                        />
                      </div>
                    )}
                  </Match>
                </Switch>
              )}
            </Match>
          </Switch>
        )}
      </For>
      <Show when={!props.live && text()}>
        <div
          class={cls(
            "-mt-1 -mb-3 -ms-1.5 transition-opacity duration-150 motion-reduce:transition-none",
            props.last ? "opacity-100" : "opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100",
          )}
        >
          <ReplyActions text={text()} />
        </div>
      </Show>
    </div>
  )
}

function PlanPill(props: { entries: readonly PlanEntry[]; expired: boolean }) {
  const current = () => {
    const active = props.entries.findIndex((e) => e.status === "in_progress")
    return active >= 0 ? active : props.entries.findIndex((e) => e.status === "pending")
  }
  return (
    <Collapsible class="group/plan">
      <CollapsibleTrigger
        class={cls(
          "flex h-9 w-full items-center gap-2 px-3 text-start text-[13px] transition-colors focus-visible:-outline-offset-2 motion-reduce:transition-none",
          !props.expired && "hover:bg-hover",
        )}
      >
        <Icon name="listChecks" class="size-3.5 text-ink-subtle" />
        <Show when={current() >= 0} fallback={<span class="font-medium text-ink">All {props.entries.length} steps done</span>}>
          <span class="shrink-0 font-medium text-ink">
            Step {current() + 1} of {props.entries.length}
          </span>
          <span class="min-w-0 truncate text-ink-muted">{props.entries[current()]?.content}</span>
        </Show>
        <Show when={props.expired}>
          <Badge tone="outline" size="xs" class="ms-auto">
            Ended
          </Badge>
        </Show>
        <Icon
          name="chevronDown"
          class={cls(
            "size-3.5 rotate-180 text-ink-subtle transition-transform duration-150 group-data-open/plan:rotate-0 motion-reduce:transition-none",
            !props.expired && "ms-auto",
          )}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel class="ui-collapsible-panel">
        <ol class="flex flex-col gap-2 px-3 pt-1 pb-3">
          <For each={props.entries}>
            {(entry) => (
              <li class="flex items-center gap-2 text-[13px]">
                <Switch fallback={<Icon name="circle" class="size-3.5 text-ink-subtle" />}>
                  <Match when={entry.status === "completed"}>
                    <Icon name="check" class="size-3.5 text-success" />
                  </Match>
                  <Match when={entry.status === "in_progress"}>
                    <span class="grid size-3.5 place-items-center">
                      <span class="size-2 rounded-full bg-accent" />
                    </span>
                  </Match>
                </Switch>
                <span class={cls(entry.status === "completed" ? "text-ink-subtle line-through" : "text-ink")}>{entry.content}</span>
              </li>
            )}
          </For>
        </ol>
      </CollapsiblePanel>
    </Collapsible>
  )
}

function QueuePanel(props: {
  queue: readonly QueuedPrompt[]
  agent: string
  running: boolean
  onRemove: (key: string) => void
  onSendNow: (key: string) => void
}) {
  return (
    <section aria-label="Queued messages" class="ui-enter flex flex-col p-1">
      <p class="px-2 pt-1 pb-0.5 text-xs text-ink-subtle">
        {props.running ? `Sends when ${props.agent} finishes` : "Not sent yet"}
      </p>
      <ul class="flex flex-col">
        <For each={props.queue}>
          {(queued, index) => (
            <li class="flex min-w-0 items-center gap-2 rounded-lg py-0.5 ps-2 pe-0.5 text-[13px]">
              <Icon name="send" class="size-3.5 text-ink-subtle" />
              <span class="min-w-0 flex-1 truncate text-ink">{queued.text || `${queued.attachments.length} attached files`}</span>
              <Show when={!props.running && index() === 0}>
                <Button size="xs" variant="secondary" onClick={() => props.onSendNow(queued.key)}>
                  Send now
                </Button>
              </Show>
              <IconButton
                icon="close"
                label={`Remove queued message ${index() + 1}`}
                size="xs"
                onClick={() => props.onRemove(queued.key)}
              />
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}

function selectChoices(option: SessionConfigOption): Choice[] {
  if (option.type !== "select") return []
  const out: Choice[] = []
  for (const entry of option.options) {
    if ("value" in entry) out.push({ value: entry.value, label: entry.name, description: entry.description ?? undefined })
    else for (const nested of entry.options) out.push({ value: nested.value, label: nested.name, description: nested.description ?? undefined })
  }
  return out
}

function currentValue(option: SessionConfigOption): string {
  return option.type === "select" ? String(option.currentValue) : ""
}

function contextWarning(usage: SessionUsage | null): string | null {
  if (!usage || usage.size <= 0) return null
  const pct = Math.round((usage.used / usage.size) * 100)
  return pct >= 70 ? `Memory ${pct}% full` : null
}

async function uploadAttachment(files: FilesApi, file: File): Promise<string> {
  const dot = file.name.lastIndexOf(".")
  const base = dot > 0 ? file.name.slice(0, dot) : file.name
  const ext = dot > 0 ? file.name.slice(dot) : ""
  for (let copy = 1; copy <= 10; copy += 1) {
    const path = copy === 1 ? file.name : `${base} (${copy})${ext}`
    try {
      await files.put(path, file)
      return path
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 412) throw error
    }
  }
  throw new Error("A file with that name already exists.")
}

export function Composer(props: {
  modelPicker?: JSX.Element
  agent: string
  running: boolean
  config: readonly SessionConfigOption[]
  usage: SessionUsage | null
  draft: Draft
  currentDraft?: () => Draft
  onDraft: (draft: Draft) => void
  onAddAttachment?: (path: string) => void
  onSend: (prompt: Prompt) => unknown
  canSend?: boolean
  clearOnSend?: boolean
  onCancel: () => void
  onConfigure: (configId: string, value: string) => void
  commands: readonly AvailableCommand[]
  tools?: ConnectorMenu
  placeholder?: string
  autofocus?: boolean
  textareaRef?: (element: HTMLTextAreaElement) => void
}) {
  const { files } = useLoftd()
  const [textarea, setTextarea] = createSignal<HTMLTextAreaElement>()
  const [uploading, setUploading] = createSignal<readonly { readonly id: number; readonly name: string }[]>([])
  const [uploadError, setUploadError] = createSignal<string | null>(null)
  const [uploadNote, setUploadNote] = createSignal("")
  const [sendPending, setSendPending] = createSignal(false)
  const [selectedFiles, setSelectedFiles] = createSignal<File[]>([])
  const pending = new Map<number, { readonly id: number; readonly name: string }>()
  let requested = false
  let failed = false
  let active = true
  let nextUpload = 0
  useSubscription(() => () => {
    active = false
  })
  const quotes = () => props.draft.quotes ?? []
  const currentDraft = () => props.currentDraft?.() ?? props.draft
  const ready = () => Boolean(props.draft.text.trim() || props.draft.attachments.length || quotes().length)
  const canSend = () => props.canSend !== false
  const keepQuotes = (draft: Draft): Draft => ({ ...draft, quotes: currentDraft().quotes })
  const requestSend = (value: boolean) => {
    requested = value
    setSendPending(value)
  }
  const changeDraft = (value: Draft) => {
    requestSend(false)
    props.onDraft(value)
  }
  const dispatch = () => {
    requestSend(false)
    if (!active || !canSend()) return
    const value = currentDraft()
    if (!value.text.trim() && value.attachments.length === 0 && !value.quotes?.length) return
    const sent = props.onSend({ text: encodePromptWithQuotes(value.text, value.quotes), attachments: [...value.attachments] })
    if (sent !== false && props.clearOnSend !== false) props.onDraft(emptyDraft)
  }
  const flushUploads = () => {
    if (!active || pending.size > 0 || !requested || failed) return
    dispatch()
  }
  const send = () => {
    if (!canSend() || !ready()) return
    if (pending.size > 0) {
      requestSend(true)
      return
    }
    dispatch()
  }
  const removeQuote = (index: number) => {
    changeDraft({ text: props.draft.text, attachments: props.draft.attachments, quotes: quotes().filter((_, at) => at !== index) })
  }
  const removeAttachment = (path: string) => {
    changeDraft(keepQuotes({ text: props.draft.text, attachments: props.draft.attachments.filter((p) => p !== path) }))
  }
  const addAttachment = (path: string) => {
    if (!active) return
    const current = currentDraft()
    if (!current.attachments.includes(path)) props.onDraft({ ...current, attachments: [...current.attachments, path] })
  }
  const attachOne = async (file: File) => {
    const upload = { id: ++nextUpload, name: file.name }
    const commit = props.onAddAttachment ?? addAttachment
    pending.set(upload.id, upload)
    setUploading([...pending.values()])
    setUploadNote(`Uploading ${file.name}.`)
    try {
      const path = await uploadAttachment(files, file)
      commit(path)
      if (active) setUploadNote(`Uploaded ${path}.`)
    } catch {
      failed = true
      if (active) {
        setUploadError(`Couldn't upload ${file.name}`)
        requestSend(false)
      }
    } finally {
      pending.delete(upload.id)
      if (active) {
        setUploading([...pending.values()])
        if (pending.size === 0) {
          setSelectedFiles([])
          queueMicrotask(flushUploads)
        }
      }
    }
  }
  const attach = (picked: readonly File[]) => {
    requestSend(false)
    if (pending.size === 0) {
      failed = false
      setUploadError(null)
    }
    for (const file of picked) void attachOne(file)
  }
  const skill = () => skillIn(props.draft.text, props.commands)
  const useSkill = (command: AvailableCommand) => {
    const rest = skill() ? withoutSkill(props.draft.text) : props.draft.text
    changeDraft(keepQuotes({ text: `/${command.name} ${rest}`, attachments: props.draft.attachments }))
    textarea()?.focus()
  }
  const useConnector = (connector: Connector) => {
    changeDraft(keepQuotes({ text: withPrompt(props.draft.text, connectorPrompt(connector)), attachments: props.draft.attachments }))
    textarea()?.focus()
  }
  const model = () => props.config.find((o) => o.category === "model" && o.type === "select")
  const mode = () => props.config.find((o) => o.category === "mode" && o.type === "select")
  const thoughtLevel = () => props.config.find((o) => o.category === "thought_level" && o.type === "select")
  return (
    <FileInput aria-label="Attach files" multiple value={selectedFiles()} onValueChange={(picked, details) => {
      setSelectedFiles(picked)
      if (details.added.length > 0) attach(details.added)
    }}>
      <FileInputDropzone
        pasteTarget={() => textarea()}
        class="group/drop @container/composer relative block rounded-2xl border border-edge bg-raised shadow-card transition-colors focus-within:border-edge-focus data-dragging:border-accent data-dragging:bg-accent-soft motion-reduce:transition-none"
      >
        <span
          aria-hidden="true"
          class="ui-drag-beam pointer-events-none invisible absolute inset-0 rounded-2xl group-data-dragging/drop:visible"
        />
        <Show when={skill()}>
          {(command) => (
            <div class="flex items-center gap-1.5 px-3 pt-3">
              <span class="inline-flex h-7 items-center gap-1.5 rounded-full bg-accent-soft ps-2.5 pe-1 text-xs font-medium text-accent-ink">
                <Icon name="book" class="size-3.5" />
                {skillTitle(command().name)}
                <IconButton
                  icon="close"
                  size="xs"
                  label={`Don't use ${skillTitle(command().name)}`}
                  onClick={() => changeDraft(keepQuotes({ text: withoutSkill(props.draft.text), attachments: props.draft.attachments }))}
                />
              </span>
              <Show when={command().input?.hint}>{(hint) => <span class="truncate text-xs text-ink-subtle">Add {hint()}</span>}</Show>
            </div>
          )}
        </Show>
        <Show when={quotes().length > 0}>
          <ul aria-label="Quoted excerpts" class="flex flex-wrap gap-1.5 px-3 pt-3">
            <For each={quotes()}>{(quote, index) => <QuoteChip quote={quote} onRemove={() => removeQuote(index())} />}</For>
          </ul>
        </Show>
        <Show when={uploading().length > 0}>
          <ul aria-label="Uploading files" class="flex flex-wrap gap-1.5 px-3 pt-3">
            <For each={uploading()}>
              {(upload) => (
                <li class="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg bg-chip px-2 text-xs text-ink-muted">
                  <Spinner class="size-3.5" />
                  Uploading {upload.name}
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={props.draft.attachments.length > 0}>
          <ul aria-label="Files to send" class="flex flex-wrap gap-1.5 px-3 pt-3">
            <For each={props.draft.attachments}>
              {(path) => (
                <FileChip path={path} onRemove={() => removeAttachment(path)} />
              )}
            </For>
          </ul>
        </Show>
        <Textarea
          ref={(element: HTMLTextAreaElement) => {
            setTextarea(element)
            props.textareaRef?.(element)
          }}
          aria-label={`Message ${props.agent}`}
          placeholder={props.placeholder ?? `Ask ${props.agent} to research, write, or organize something…`}
          autoResize
          autofocus={props.autofocus}
          rows={1}
          value={props.draft.text}
          onValueChange={(value) => changeDraft(keepQuotes({ text: value, attachments: currentDraft().attachments }))}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !softKeyboard()) {
              event.preventDefault()
              send()
            }
          }}
          class="block max-h-60 min-h-12 w-full resize-none bg-transparent px-4 pt-4 pb-1 text-sm/6 text-ink caret-accent outline-none placeholder:text-ink-subtle"
        />
        <div data-composer="toolbar" class="flex min-w-0 flex-wrap items-center gap-1 px-2 pb-2">
          <FileInputTrigger
            aria-label="Attach files"
            class="ui-button-frame ui-btn-ghost inline-flex size-7 shrink-0 items-center justify-center rounded-lg select-none"
          >
            <Icon name="plus" />
          </FileInputTrigger>
          <ToolsMenu showLabel={props.config.length === 0 && !props.running} commands={props.commands} tools={props.tools} onSkill={useSkill} onConnector={useConnector} />
          <Show when={mode()}>
            {(option) => (
              <div data-composer="mode" class="flex min-w-0 max-w-36 shrink-0 [&>button]:min-w-0 [&>button>span:first-child]:truncate">
                <ChoiceSelect
                  label={option().name}
                  items={selectChoices(option())}
                  value={currentValue(option())}
                  onValueChange={(value) => props.onConfigure(option().id, value)}
                />
              </div>
            )}
          </Show>
          <ScopePopover />
          <div class="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            <Show when={contextWarning(props.usage)}>{(warning) => <span class="text-xs text-warning">{warning()}</span>}</Show>
            <Show when={uploading().length > 0}>
              <span class="text-xs text-ink-subtle">{sendPending() ? "Sends when uploads finish" : "Uploading files…"}</span>
            </Show>
            <Show when={thoughtLevel()}>
              {(option) => (
                <div data-composer="reasoning" class="flex min-w-0 max-w-28 shrink-0 [&>button]:min-w-0 [&>button>span:first-child]:truncate">
                  <ChoiceSelect
                    label={option().name}
                    items={selectChoices(option())}
                    value={currentValue(option())}
                    onValueChange={(value) => props.onConfigure(option().id, value)}
                  />
                </div>
              )}
            </Show>
            <Show when={model()} fallback={props.modelPicker}>
              {(option) => (
                <div data-composer="model" class="flex min-w-0 max-w-40 shrink-0 justify-end [&>button]:min-w-0 [&>button>span:first-child]:truncate">
                  <ChoiceSelect
                    label={option().name}
                    items={selectChoices(option())}
                    value={currentValue(option())}
                    onValueChange={(value) => props.onConfigure(option().id, value)}
                  />
                </div>
              )}
            </Show>
            <Show when={props.running}>
              <IconButton icon="stop" label="Stop" variant="secondary" shape="round" size="md" onClick={() => props.onCancel()} />
            </Show>
            <Show when={!props.running || ready()}>
              <IconButton
                icon="send"
                label={props.running ? "Queue message" : "Send"}
                variant={ready() && canSend() ? "primary" : "subtle"}
                shape="round"
                size="md"
                disabled={!ready() || !canSend()}
                onClick={send}
              />
            </Show>
          </div>
        </div>
        <Show when={uploadError()}>
          {(message) => (
            <div class="px-2 pb-2">
              <ErrorNotice message={message()} />
            </div>
          )}
        </Show>
        <LiveStatus message={uploadNote()} />
      </FileInputDropzone>
    </FileInput>
  )
}

function TakeoverBanner(props: { agent: string; onHandBack: () => void }) {
  return (
    <section aria-label="Desktop control" class="ui-enter flex items-center gap-3 bg-warning-soft py-2 ps-3 pe-2">
      <Icon name="hand" class="text-warning" />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-[13px] font-medium text-ink">You're using the desktop</span>
        <span class="text-xs text-ink-muted">{props.agent} can look but won't click or type until you hand it back.</span>
      </span>
      <Button size="sm" variant="secondary" icon="check" onClick={() => props.onHandBack()}>
        Hand back
      </Button>
    </section>
  )
}

export function Conversation(props: {
  view: SessionView
  agent: string
  running: boolean
  draft: Draft
  currentDraft?: () => Draft
  onDraft: (draft: Draft) => void
  onAddAttachment?: (path: string) => void
  onSend: (prompt: Prompt) => unknown
  canSend?: boolean
  onCancel: () => void
  onAnswer: (requestId: string, optionId: string) => void
  onConfigure: (configId: string, value: string) => void
  onUnqueue: (key: string) => void
  onSendQueued: (key: string) => void
  onRetry: () => void
  onClearActionError?: () => void
  onOpenFile: (path: string) => void
  onWatch: () => void
  awaitingApproval: boolean
  commands: readonly AvailableCommand[]
  tools?: ConnectorMenu
  takeover: boolean
  onHandBack: () => void
  onTakeControl: () => void
  onAnswerQuestion?: (text: string) => unknown
  onContinue?: () => void
  composerRef?: (element: HTMLTextAreaElement) => void
}) {
  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  const [cited, setCited] = createSignal<string | null>(null)
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findAt, setFindAt] = createSignal(0)
  let findInput: HTMLInputElement | undefined
  let findReturn: HTMLElement | null = null
  let composerArea: HTMLTextAreaElement | undefined
  let conversationRoot: HTMLDivElement | undefined
  const findFound = () => findMatches(scroller(), findQuery())
  const stepFind = (by: number) => {
    const list = findMatches(scroller(), findQuery())
    if (list.length === 0) return
    const next = (findAt() + by + list.length) % list.length
    setFindAt(next)
    markFind(list, next)
  }
  const openFind = () => {
    if (findOpen()) {
      findInput?.focus()
      return
    }
    findReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setFindOpen(true)
    queueMicrotask(() => findInput?.focus())
  }
  const closeFind = () => {
    setFindOpen(false)
    setFindQuery("")
    setFindAt(0)
    clearFindMark()
    const back = findReturn
    findReturn = null
    queueMicrotask(() => back?.focus())
  }
  const findCount = () => {
    if (findQuery().trim().length === 0) return ""
    const total = findFound().length
    if (total === 0) return "No matches"
    return `${Math.min(findAt(), total - 1) + 1} of ${total}`
  }
  const awaitingFirst = () => props.running && segments().at(-1)?.kind === "user"
  const tray = () => props.view.queue.length > 0 || Boolean(props.view.plan) || props.takeover
  const segments = createMemo(() => toSegments(toBlocks(props.view.items)))
  const stick = useStickToBottom(scroller, () => JSON.stringify(props.view.items.at(-1) ?? null) + props.view.items.length)
  const answerQuestion = (text: string) => {
    if (props.running || props.canSend === false) return false
    if (props.onAnswerQuestion) return props.onAnswerQuestion(text)
    return props.onSend({ text, attachments: [] })
  }
  const cite = (text: string) => {
    const quote: QuoteRef = { text: text.slice(0, 400).trim() }
    props.onDraft({ ...props.draft, quotes: [...(props.draft.quotes ?? []), quote] })
    window.getSelection()?.removeAllRanges()
    setCited(null)
    composerArea?.focus()
  }
  const captureSelection = () => {
    const selection = window.getSelection()
    const text = selection?.toString().trim() ?? ""
    const anchor = selection?.anchorNode
    const element = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null)
    setCited(text.length > 0 && element?.closest("[data-turn-prose]") ? text : null)
  }
  useDocumentEvent("keydown", (event) => {
    if (!(event.target instanceof Node) || !conversationRoot?.contains(event.target)) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault()
      openFind()
    }
  })
  return (
    <div
      ref={(element) => {
        conversationRoot = element
      }}
      class="flex min-h-0 flex-1 flex-col"
    >
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={setScroller}
          role="presentation"
          class="ui-scroll-fade min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
          onPointerUp={() => captureSelection()}
          onScroll={() => setCited(null)}
        >
          <div class="mx-auto flex max-w-3xl flex-col gap-6 px-6 pt-6 pb-10">
            <For each={segments()} keyed={(segment) => segment.key}>
              {(segment, index) => (
                <Switch>
                  <Match when={segmentOf(segment(), "user")}>{(user) => <UserMessage item={user().item} />}</Match>
                  <Match when={segmentOf(segment(), "turn")}>
                    {(turn) => (
                      <Turn
                        blocks={turn().blocks}
                        agent={props.agent}
                        live={props.running && index() === segments().length - 1}
                        last={index() === segments().length - 1}
                        onAnswer={props.onAnswer}
                        onAnswerQuestion={answerQuestion}
                        canAnswerQuestion={!props.running && props.canSend !== false && index() === segments().length - 1}
                        onOpenFile={props.onOpenFile}
                        onRetry={props.onRetry}
                        onContinue={props.onContinue}
                        onWatch={props.onWatch}
                        control={props.takeover}
                        onTakeControl={props.onTakeControl}
                      />
                    )}
                  </Match>
                </Switch>
              )}
            </For>
            <Show when={awaitingFirst()}>
              <p class="ui-enter flex min-h-7 items-center gap-2 text-[13px] text-ink-muted">
                <Spinner class="size-3.5 text-ink-muted" />
                <span>Working…</span>
              </p>
            </Show>
            <Show when={props.view.outcomeUnknown}>
              {(outcome) => (
                <output data-outcome={outcome().reconnected ? "reconnected" : "lost"} class="text-xs text-ink-muted">
                  {unknownLine(outcome())}
                </output>
              )}
            </Show>
          </div>
        </div>
        <Show when={findOpen()}>
          <div class="ui-enter absolute end-3 top-2 z-10 flex items-center gap-2 rounded-xl border border-edge bg-raised px-2 py-1 shadow-pop">
            <Icon name="search" class="size-3.5 text-ink-subtle" />
            <Input
              ref={(element: HTMLInputElement) => {
                findInput = element
                queueMicrotask(() => element.focus())
              }}
              aria-label="Find in this task"
              placeholder="Find in this task"
              value={findQuery()}
              onValueChange={(value) => {
                setFindQuery(value)
                setFindAt(0)
                markFind(findMatches(scroller(), value), 0)
              }}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  stepFind(event.shiftKey ? -1 : 1)
                  return
                }
                if (event.key === "Escape") {
                  event.preventDefault()
                  closeFind()
                }
              }}
              class="h-6 w-44 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
            />
            <span class="min-w-14 text-end text-xs text-ink-muted tabular-nums">{findCount()}</span>
            <IconButton icon="close" label="Close find" size="xs" onClick={closeFind} />
          </div>
        </Show>
        <Show when={!stick.pinned()}>
          <div class="ui-enter pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
            <Button size="sm" variant="secondary" icon="arrowDown" class="pointer-events-auto" onClick={() => stick.toBottom()}>
              Jump to latest
            </Button>
          </div>
        </Show>
        <Show when={cited()}>
          {(text) => (
            <div class="ui-enter pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
              <BaseButton
                onMouseDown={(event: MouseEvent) => event.preventDefault()}
                onClick={() => cite(text())}
                class="ui-button-frame ui-btn-secondary pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium select-none"
              >
                <Icon name="chat" class="size-3.5" />
                Cite in composer
              </BaseButton>
            </div>
          )}
        </Show>
      </div>
      <div class="shrink-0 overflow-hidden pt-1 [scrollbar-gutter:stable_both-edges]">
        <div class="mx-auto flex w-full max-w-3xl flex-col px-6 pb-4">
          <Show when={tray()}>
            <div data-composer="tray" class="mx-4 flex flex-col divide-y divide-line overflow-clip rounded-t-xl border border-b-0 border-line bg-sunken">
              <Show when={props.view.queue.length > 0}>
                <QueuePanel
                  queue={props.view.queue}
                  agent={props.agent}
                  running={props.running}
                  onRemove={props.onUnqueue}
                  onSendNow={props.onSendQueued}
                />
              </Show>
              <Show when={props.view.plan}>{(entries) => <PlanPill entries={entries()} expired={props.view.planExpired} />}</Show>
              <Show when={props.takeover}>
                <TakeoverBanner agent={props.agent} onHandBack={props.onHandBack} />
              </Show>
            </div>
          </Show>
          <Composer
            commands={props.commands}
            tools={props.tools}
            agent={props.agent}
            running={props.running}
            config={props.view.config}
            usage={props.view.usage}
            draft={props.draft}
            currentDraft={props.currentDraft}
            onDraft={props.onDraft}
            onAddAttachment={props.onAddAttachment}
            onSend={props.onSend}
            canSend={props.canSend}
            onCancel={props.onCancel}
            onConfigure={props.onConfigure}
            placeholder={props.awaitingApproval ? `Or tell ${props.agent} what to do instead…` : undefined}
            autofocus
            textareaRef={(element) => {
              composerArea = element
              props.composerRef?.(element)
            }}
          />
          <Show when={props.view.actionError}>
            {(message) => (
              <ErrorNotice
                class="mt-2"
                message={message()}
                actions={props.onClearActionError && <Button size="sm" variant="ghost" onClick={() => props.onClearActionError?.()}>Dismiss</Button>}
              />
            )}
          </Show>
        </div>
      </div>
    </div>
  )
}

type Suggestion = { readonly id: string; readonly icon: Parameters<typeof Icon>[0]["name"]; readonly label: string; readonly prompt: string }

const SUGGESTIONS: readonly Suggestion[] = [
  { id: "files", icon: "folder", label: "Summarize what's in my files", prompt: "Look through my workspace files and give me a short summary of what's there and what each file is for." },
  { id: "brief", icon: "search", label: "Research competitors and write a one-page brief", prompt: "Research our three main competitors and write a one-page brief comparing their pricing, positioning, and recent news. Save it to my files." },
  { id: "chart", icon: "table", label: "Turn a spreadsheet into a chart and summary", prompt: "Turn sales-q3.csv into a chart and a short written summary of the main trends." },
  { id: "email", icon: "mail", label: "Draft a follow-up email from my notes", prompt: "Draft a short, friendly follow-up email based on my latest meeting notes. Show me the draft before saving it." },
  { id: "actions", icon: "clipboard", label: "Pull action items out of meeting notes", prompt: "Read my meeting notes and list every action item with an owner and a due date where one was mentioned." },
  { id: "deals", icon: "plug", label: "Check which deals need attention this week", prompt: "Look at my open deals in HubSpot and tell me which ones need attention this week." },
  { id: "invoice", icon: "download", label: "Get this month's invoice from a supplier portal", prompt: "Open our supplier portal, let me sign in, then download this month's invoice and save it to my files." },
  { id: "pricing", icon: "globe", label: "Check a website's pricing for me", prompt: "Visit a company's pricing page in the browser and summarize their plans in a small table. Ask me which company first." },
]

const BATCH = 3

export function Welcome(props: {
  modelPicker?: JSX.Element
  agent: string
  commands: readonly AvailableCommand[]
  tools?: ConnectorMenu
  draft: Draft
  currentDraft?: () => Draft
  onDraft: (draft: Draft) => void
  onAddAttachment?: (path: string) => void
  onSend: (prompt: Prompt) => unknown
  canSend?: boolean
  composerRef?: (element: HTMLTextAreaElement) => void
}) {
  const [offset, setOffset] = createSignal(0)
  const [preview, setPreview] = createSignal<string | null>(null)
  let textarea: HTMLTextAreaElement | undefined
  const batch = () => Array.from({ length: BATCH }, (_, i) => SUGGESTIONS[(offset() + i) % SUGGESTIONS.length]).filter((s): s is Suggestion => s !== undefined)
  return (
    <div class="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-[22vh] pb-16">
      <div class="flex w-full max-w-[720px] flex-col gap-8">
        <h1 class="text-center text-3xl font-medium tracking-tight text-ink">What should we work on?</h1>
        <Composer
          commands={props.commands}
          tools={props.tools}
          agent={props.agent}
          running={false}
          modelPicker={props.modelPicker}
          config={[]}
          usage={null}
          draft={props.draft}
          currentDraft={props.currentDraft}
          onDraft={props.onDraft}
          onAddAttachment={props.onAddAttachment}
          onSend={props.onSend}
          canSend={props.canSend}
          clearOnSend={false}
          onCancel={() => undefined}
          onConfigure={() => undefined}
          placeholder={preview() ?? undefined}
          autofocus
          textareaRef={(element) => {
            textarea = element
            props.composerRef?.(element)
          }}
        />
        <Show when={props.draft.text.trim().length === 0}><div class="group/sug -mt-4 flex flex-col items-start gap-px">
          <ul aria-label="Suggestions" class="flex w-full flex-col items-start gap-px">
            <For each={batch()}>
              {(suggestion, index) => (
                <li class="ui-enter max-w-full" style={{ "animation-delay": `${index() * 30}ms` }}>
                  <BaseButton
                    onClick={() => {
                      setPreview(null)
                      props.onDraft({ text: suggestion.prompt, attachments: props.draft.attachments, quotes: props.draft.quotes })
                      textarea?.focus()
                    }}
                    onPointerEnter={() => setPreview(suggestion.prompt)}
                    onPointerLeave={() => setPreview(null)}
                    class="inline-flex h-9 max-w-full items-center gap-3 rounded-lg px-4 text-[13px] text-ink-muted transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none"
                  >
                    <Icon name={suggestion.icon} class="text-current" />
                    <span class="min-w-0 truncate">{suggestion.label}</span>
                  </BaseButton>
                </li>
              )}
            </For>
          </ul>
          <Button
            size="xs"
            variant="ghost"
            icon="shuffle"
            class="ms-2 opacity-0 group-hover/sug:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
            onClick={() => setOffset((offset() + BATCH) % SUGGESTIONS.length)}
          >
            Show other ideas
          </Button>
        </div></Show>
      </div>
    </div>
  )
}
