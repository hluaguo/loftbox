import type { AvailableCommand } from "@agentclientprotocol/sdk"
import { useDocumentEvent } from "@loftbox/shared/effects"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { cls } from "@loftbox/shared/ui/cls"
import { EmptyState } from "@loftbox/shared/ui/empty-state"
import { Icon } from "@loftbox/shared/ui/icon"
import { Segmented } from "@loftbox/shared/ui/segmented"
import type { JSX } from "@solidjs/web"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Input } from "@ui-sdk/solid/input"
import { createMemo, createSignal, For, onSettled, Show } from "solid-js"
import { APP_CATEGORIES, type CatalogApp } from "../state/apps.ts"
import { AppMark } from "./app-mark.tsx"
import { fromAdmin, skillTitle } from "./tools-menu.tsx"

const SECTIONS = [
  { value: "all", label: "All" },
  { value: "apps", label: "Apps" },
  { value: "skills", label: "Skills" },
  { value: "added", label: "Added" },
] as const

const NO_MATCH: Readonly<Record<string, { readonly title: string; readonly hint: string }>> = {
  added: { title: "Nothing added yet", hint: "Apps you add show up here and in the composer's Skills and apps menu." },
  skills: { title: "No skills yet", hint: "Skills come from your agent, so they appear here once it offers one." },
}

function Tile(props: { large?: boolean; children: JSX.Element }) {
  return (
    <span class={cls("grid shrink-0 place-items-center rounded-xl border border-line bg-surface text-ink", props.large ? "size-14" : "size-10")}>
      {props.children}
    </span>
  )
}

function Row(props: {
  tile: JSX.Element
  name: string
  note?: string
  summary: string
  trailing?: JSX.Element
  onOpen: () => void
  ref?: (element: HTMLElement) => void
}) {
  return (
    <li class="group/row relative flex min-w-0 items-center gap-3 rounded-xl p-2 transition-colors focus-within:bg-hover hover:bg-hover motion-reduce:transition-none">
      {props.tile}
      <BaseButton
        ref={(element: HTMLButtonElement) => props.ref?.(element)}
        onClick={() => props.onOpen()}
        class="flex min-w-0 flex-1 flex-col rounded-lg text-start after:absolute after:inset-0"
      >
        <span class="truncate text-[13px] font-medium text-ink">{props.name}</span>
        <span class="w-full truncate text-xs text-ink-muted" title={props.summary}>
          <Show when={props.note}>{(note) => <>{note()} · </>}</Show>
          {props.summary}
        </span>
      </BaseButton>
      {props.trailing}
    </li>
  )
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section aria-label={props.title} class="mt-8 flex flex-col">
      <h2 class="border-b border-line pb-2 text-sm font-medium text-ink">{props.title}</h2>
      <ul class="-mx-2 mt-2 grid grid-cols-[repeat(auto-fill,minmax(min(22rem,100%),1fr))] gap-x-4 gap-y-1">{props.children}</ul>
    </section>
  )
}

function AppDetail(props: {
  app: CatalogApp
  agent: string
  added: boolean
  onBack: () => void
  onAdded: (added: boolean) => void
  onUse: (idea?: string) => void
  onSignIn: () => void
}) {
  let heading: HTMLHeadingElement | undefined
  onSettled(() => {
    queueMicrotask(() => heading?.focus())
  })
  return (
    <div class="mx-auto w-full max-w-2xl px-6 pt-4 pb-12">
      <Button size="sm" variant="ghost" class="-ms-3" onClick={() => props.onBack()}>
        <Icon name="chevronRight" class="size-3.5 rotate-180" />
        Marketplace
      </Button>
      <div class="mt-4 flex flex-wrap items-center gap-4">
        <Tile large>
          <AppMark app={props.app} class="size-7" />
        </Tile>
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <h1
            ref={(element) => {
              heading = element
            }}
            tabindex="-1"
            class="w-fit text-xl font-semibold tracking-tight text-ink"
          >
            {props.app.name}
          </h1>
          <p class="text-[13px] text-ink-muted">{props.app.summary}</p>
        </div>
        <div class="flex items-center gap-2">
          <Button size="sm" onClick={() => props.onAdded(!props.added)} aria-label={props.added ? `Remove ${props.app.name}` : `Add ${props.app.name}`}>
            {props.added ? "Remove" : "Add"}
          </Button>
          <Button size="sm" variant="primary" onClick={() => props.onUse()}>
            Use in a task
          </Button>
        </div>
      </div>
      <Show when={props.app.ideas.length > 0}>
        <section aria-label="Try asking" class="mt-8 flex flex-col">
          <h2 class="text-sm font-medium text-ink">Try asking</h2>
          <ul class="mt-3 flex flex-col gap-1 rounded-xl border border-line p-1">
            <For each={props.app.ideas}>
              {(idea) => (
                <li>
                  <BaseButton
                    onClick={() => props.onUse(idea)}
                    class="group/idea flex w-full items-center gap-3 rounded-lg px-3 py-2 text-start text-[13px] text-ink transition-colors hover:bg-hover motion-reduce:transition-none"
                  >
                    <span class="min-w-0 flex-1 first-letter:uppercase">{idea}</span>
                    <Icon name="chevronRight" class="size-3.5 text-ink-muted" />
                  </BaseButton>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
      <Show when={props.app.connector} fallback={
        <section aria-label="How it works" class="mt-8 flex flex-col">
          <h2 class="text-sm font-medium text-ink">How it works</h2>
          <div class="mt-3 flex flex-col divide-y divide-line rounded-xl border border-line px-4">
            <div class="flex flex-wrap items-center gap-3 py-3">
              <Icon name="lock" class="text-ink-muted" />
              <div class="flex min-w-48 flex-1 flex-col gap-1">
                <h3 class="text-[13px] text-ink">Sign in yourself</h3>
                <p class="text-xs/5 text-ink-muted">
                  Open {props.app.site} in the desktop browser and sign in with your own account. Type your password there, not in a task.
                </p>
              </div>
              <Button size="sm" onClick={() => props.onSignIn()}>
                Open desktop
              </Button>
            </div>
            <div class="flex items-center gap-3 py-3">
              <Icon name="monitor" class="text-ink-muted" />
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <h3 class="text-[13px] text-ink">{props.agent} works in the browser</h3>
                <p class="text-xs/5 text-ink-muted">
                  It sees and does what your account allows on the site. You can watch or take over on the desktop at any time.
                </p>
              </div>
            </div>
            <div class="flex items-center gap-3 py-3">
              <Icon name="shield" class="text-ink-muted" />
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <h3 class="text-[13px] text-ink">Your admin decides which sites open</h3>
                <p class="text-xs/5 text-ink-muted">If {props.app.site} is blocked, ask your admin to allow it.</p>
              </div>
            </div>
          </div>
        </section>
      }>
        {(connector) => (
          <section aria-label="Connector" class="mt-8 flex flex-col items-start gap-2">
            <h2 class="text-sm font-medium text-ink">Connector</h2>
            <p class="text-xs/5 text-ink-muted">{props.agent} can use this connector in your tasks.</p>
            <Show when={connector().loginUrl}>{(url) => (
              <a class="text-sm text-ink underline" href={url()} target="_blank" rel="noopener noreferrer">Sign in to {props.app.name}</a>
            )}</Show>
          </section>
        )}
      </Show>
    </div>
  )
}

export function Marketplace(props: {
  apps: readonly CatalogApp[]
  agent: string
  commands: readonly AvailableCommand[]
  added: readonly string[]
  onAdded: (app: CatalogApp, added: boolean) => void
  onUseApp: (app: CatalogApp, idea?: string) => void
  onUseSkill: (command: AvailableCommand) => void
  onSignIn: () => void
}) {
  const [query, setQuery] = createSignal("")
  const [section, setSection] = createSignal<string>("all")
  const [openId, setOpenId] = createSignal<string | null>(null)
  const rows = new Map<string, HTMLElement>()
  let root: HTMLElement | undefined
  let heading: HTMLHeadingElement | undefined
  const open = () => props.apps.find((app) => app.id === openId())
  const needle = () => query().trim().toLowerCase()
  const has = (...fields: readonly string[]) => fields.some((field) => field.toLowerCase().includes(needle()))
  const apps = createMemo(() =>
    section() === "skills"
      ? []
      : props.apps.filter((app) => (section() !== "added" || props.added.includes(app.id)) && has(app.name, app.summary, app.category, app.site)),
  )
  const skills = createMemo(() =>
    section() === "all" || section() === "skills" ? props.commands.filter((command) => has(skillTitle(command.name), command.description)) : [],
  )
  const nothing = () => apps().length === 0 && skills().length === 0
  const empty = () =>
    needle().length === 0 ? NO_MATCH[section()] : { title: "No matches", hint: `Nothing in this list matches "${query().trim()}".` }
  const back = () => {
    const id = openId()
    setOpenId(null)
    queueMicrotask(() => (id === null ? undefined : rows.get(id)?.focus()))
  }
  useDocumentEvent(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !(event.target instanceof Node) || !root?.contains(event.target)) return
      if (openId() === null && query().length === 0) return
      event.preventDefault()
      if (openId() === null) setQuery("")
      else back()
    },
    { capture: true },
  )
  onSettled(() => {
    queueMicrotask(() => heading?.focus())
  })
  return (
    <div
      ref={(element) => {
        root = element
      }}
      class="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <Show
        when={open()}
        fallback={
          <div class="mx-auto flex w-full max-w-4xl flex-1 flex-col px-6 pt-4 pb-12">
            <h1
              ref={(element) => {
                heading = element
              }}
              tabindex="-1"
              class="w-fit text-xl font-semibold tracking-tight text-ink"
            >
              Marketplace
            </h1>
            <p class="mt-1 text-[13px] text-ink-muted">Apps and skills {props.agent} can use in your tasks.</p>
            <div class="mt-4 flex flex-wrap items-center gap-2">
              <div class="flex h-8 min-w-56 flex-1 items-center gap-2 rounded-lg border border-edge bg-raised px-3 text-ink-muted transition-colors focus-within:border-edge-focus motion-reduce:transition-none">
                <Icon name="search" />
                <Input
                  aria-label="Search the marketplace"
                  placeholder="Search apps and skills"
                  value={query()}
                  onValueChange={(value) => setQuery(value)}
                  class="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
                />
              </div>
              <Segmented label="Show" density="md" items={SECTIONS} value={section()} onValueChange={setSection} />
            </div>
            <Show when={nothing() ? empty() : undefined}>
              {(state) => (
                <EmptyState icon="search" title={state().title}>
                  {state().hint}
                </EmptyState>
              )}
            </Show>
            <Show when={skills().length > 0}>
              <Section title="Skills">
                <For each={skills()} keyed={(command) => command.name}>
                  {(command) => (
                    <Row
                      tile={
                        <Tile>
                          <Icon name="book" class="size-5" />
                        </Tile>
                      }
                      name={skillTitle(command().name)}
                      note={fromAdmin(command()) ? "From your admin" : undefined}
                      summary={command().description}
                      trailing={<Icon name="chevronRight" class="me-2 size-3.5 text-ink-muted" />}
                      onOpen={() => props.onUseSkill(command())}
                    />
                  )}
                </For>
              </Section>
            </Show>
            <For each={APP_CATEGORIES.filter((category) => apps().some((app) => app.category === category))}>
              {(category) => (
                <Section title={category}>
                  <For each={apps().filter((app) => app.category === category)} keyed={(app) => app.id}>
                    {(app) => (
                      <Row
                        ref={(element) => {
                          rows.set(app().id, element)
                        }}
                        tile={
                          <Tile>
                            <AppMark app={app()} class="size-5" />
                          </Tile>
                        }
                        name={app().name}
                        summary={app().summary}
                        trailing={
                          <IconButton
                            size="sm"
                            class="z-10"
                            icon={props.added.includes(app().id) ? "check" : "plus"}
                            label={props.added.includes(app().id) ? `Remove ${app().name}` : `Add ${app().name}`}
                            onClick={() => props.onAdded(app(), !props.added.includes(app().id))}
                          />
                        }
                        onOpen={() => setOpenId(app().id)}
                      />
                    )}
                  </For>
                </Section>
              )}
            </For>
          </div>
        }
      >
        {(app) => (
          <AppDetail
            app={app()}
            agent={props.agent}
            added={props.added.includes(app().id)}
            onBack={back}
            onAdded={(added) => props.onAdded(app(), added)}
            onUse={(idea) => props.onUseApp(app(), idea)}
            onSignIn={() => props.onSignIn()}
          />
        )}
      </Show>
    </div>
  )
}
