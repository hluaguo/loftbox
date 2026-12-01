import type { AvailableCommand } from "@agentclientprotocol/sdk"
import { HttpError, type DesktopControlPhase, type WorkspaceStatus } from "@loftbox/shared/api"
import { useDelayedValue, useDocumentEvent, useInterval, useSubscription, useTimeout, useTrackedEffect } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, Spinner } from "@loftbox/shared/ui/icon"
import { useWorkspaceLayout } from "@loftbox/shared/ui/layout"
import { Panel } from "@loftbox/shared/ui/panel"
import { cls } from "@loftbox/shared/ui/cls"
import { ChoiceSelect } from "@loftbox/shared/ui/select"
import { SplitView } from "@loftbox/shared/ui/split"
import { Button as BaseButton } from "@ui-sdk/solid/button"
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/solid/dialog"
import type { JSX } from "@solidjs/web"
import { createMemo, createSignal, createStore, Show, untrack } from "solid-js"
import { useLoftd } from "./loftd-context.ts"
import { needsYouReason, statusOf, vaultNeedsYou } from "./state/workspace.ts"
import { createWorkspace, pendingPermission, type Prompt, type TimelineItem } from "./state/workspace.ts"
import { appPrompt, marketplaceApps, type CatalogApp, readAddedApps, withPrompt, writeAddedApps } from "./state/apps.ts"
import { readWorkspaceStorage, writeWorkspaceStorage } from "./state/storage.ts"
import { savedFiles, type WorkItem } from "./views/activity.tsx"
import { Conversation, type Draft, emptyDraft, Welcome } from "./views/conversation.tsx"
import type { CiteSelection } from "./views/file-preview.tsx"
import { type SideTab, SidePane } from "./views/side-pane.tsx"
import { MainTabs, TASK_TAB, VIEW_TAB } from "./views/main-tabs.tsx"
import { skillIn, withoutSkill } from "./views/tools-menu.tsx"
import { Settings } from "./views/settings.tsx"
import { Routines } from "./views/routines.tsx"
import { Marketplace } from "./views/marketplace.tsx"
import { Sidebar, type WorkspaceDestination } from "./views/sidebar.tsx"

const NEW_TASK = "new"
const DRAFTS_KEY = "loftbox:drafts:v1"
const PLACE_KEY = "loftbox:place:v1"
const DEFAULT_AGENT_KEY = "loftbox:default-agent:v1"

const LOGOUT_PATH = "/_loftbox/logout"

type ViewTab = { readonly label: string; readonly body: JSX.Element }

type Place = { readonly task: string | null; readonly agent: string | null; readonly view: WorkspaceDestination | null }

function parseDraft(value: unknown): Draft | null {
  if (typeof value !== "object" || value === null) return null
  const text = Reflect.get(value, "text")
  const attachments = Reflect.get(value, "attachments")
  if (typeof text !== "string" || !Array.isArray(attachments)) return null
  const paths = attachments.filter((entry): entry is string => typeof entry === "string")
  const quotes: { readonly text: string; readonly source?: string }[] = []
  const rawQuotes = Reflect.get(value, "quotes")
  if (Array.isArray(rawQuotes)) {
    for (const quote of rawQuotes) {
      if (typeof quote !== "object" || quote === null) continue
      const body = Reflect.get(quote, "text")
      const source = Reflect.get(quote, "source")
      if (typeof body === "string") quotes.push({ text: body, source: typeof source === "string" ? source : undefined })
    }
  }
  return { text, attachments: paths, quotes }
}

function readDrafts(tenant: string | null): Record<string, Draft> {
  try {
    const raw = readWorkspaceStorage(tenant, DRAFTS_KEY)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return {}
    const drafts: Record<string, Draft> = {}
    for (const [key, value] of Object.entries(parsed)) {
      const draft = parseDraft(value)
      if (draft) drafts[key] = draft
    }
    return drafts
  } catch (error) {
    void error
    return {}
  }
}

function writeDrafts(tenant: string | null, drafts: Record<string, Draft>): void {
  writeWorkspaceStorage(tenant, DRAFTS_KEY, JSON.stringify(drafts))
}

function workItems(items: readonly TimelineItem[]): WorkItem[] {
  return items.filter((item): item is WorkItem => item.kind === "tool" || item.kind === "thought")
}

function parsePlace(value: unknown): Place | null {
  if (typeof value !== "object" || value === null) return null
  const task = Reflect.get(value, "task")
  const agent = Reflect.get(value, "agent")
  const view = Reflect.get(value, "view")
  const destination = view === "settings" || view === "connectors" || view === "routines" ? view : null
  const id = typeof task === "string" && task.length > 0 ? task : null
  const owner = typeof agent === "string" && agent.length > 0 ? agent : null
  if (id === null && destination === null) return null
  if (id !== null && owner === null) return null
  return { task: id, agent: id === null ? null : owner, view: destination }
}

function readPlace(tenant: string | null): Place | null {
  try {
    const raw = readWorkspaceStorage(tenant, PLACE_KEY)
    if (raw === null) return null
    return parsePlace(JSON.parse(raw))
  } catch (error) {
    void error
    return null
  }
}

function writePlace(tenant: string | null, place: Place | null): void {
  writeWorkspaceStorage(tenant, PLACE_KEY, place === null ? null : JSON.stringify(place))
}

export function App() {
  const loftd = useLoftd()
  const workspace = createWorkspace(loftd.sessions)
  const { state } = workspace
  const layout = useWorkspaceLayout()
  const [sideOpen, setSideOpen] = createSignal(false)
  const [sideAnimating, setSideAnimating] = createSignal(false)
  const [drawerOpen, setDrawerOpen] = createSignal(false)
  const [tabs, setTabs] = createStore<Record<string, { files: string[]; active: string }>>({})
  const [desktopWanted, setDesktopWanted] = createSignal(false)
  const [desktopAttempt, setDesktopAttempt] = createSignal(0)
  const [desktopControl, setDesktopControl] = createSignal<DesktopControlPhase>("watching")
  const [desktopWaking, setDesktopWaking] = createSignal(false)
  const [desktopError, setDesktopError] = createSignal<string | null>(null)
  let previousSideMode: "inline" | "sheet" | undefined
  useTrackedEffect(() => layout().sideMode, (mode) => {
    if (previousSideMode !== undefined && previousSideMode !== mode) {
      setDesktopControl("watching")
      setDesktopAttempt((attempt) => attempt + 1)
    }
    previousSideMode = mode
  })
  const afterMotion = useTimeout()
  const [sideTab, setSideTab] = createSignal<SideTab>("desktop")
  const [highlightFile, setHighlightFile] = createSignal<string | null>(null)
  const [highlightAttempt, setHighlightAttempt] = createSignal(0)
  const [status, setStatus] = createSignal<WorkspaceStatus | null>(null)
  const [statusError, setStatusError] = createSignal(false)
  const [identityLoaded, setIdentityLoaded] = createSignal(false)
  const [identityInvalid, setIdentityInvalid] = createSignal(false)
  const [storageTenant, setStorageTenant] = createSignal<string | null>(null)
  let verifiedTenant: string | null = null
  const [draftAgent, setDraftAgent] = createSignal<string | null>(null)
  const [preferredAgent, setPreferredAgent] = createSignal<string | null>(null)
  let draftValues: Record<string, Draft> = {}
  const [drafts, setDrafts] = createSignal(draftValues)
  const [view, setView] = createSignal<WorkspaceDestination | null>(null)
  const [viewShown, setViewShown] = createSignal(false)
  const [addedApps, setAddedApps] = createSignal<readonly string[]>([])
  const [viewAgent, setViewAgent] = createSignal<string | null>(null)
  let storedPlace: Place | null = null
  let placeRestored = false
  let placeTouched = false
  let storageEpoch = 0
  let mounted = true
  let pollingStatus = false
  let signingOut = false
  let tasksButton: HTMLButtonElement | undefined
  let viewOpener: HTMLElement | undefined
  let composerElement: HTMLTextAreaElement | undefined
  let sideToggle: HTMLButtonElement | undefined
  let restoreNewComposer = false
  useSubscription(() => () => {
    mounted = false
    storageEpoch += 1
  })
  const clearBrowserState = () => {
    storageEpoch += 1
    draftValues = {}
    setDrafts(draftValues)
    setDraftAgent(null)
    setPreferredAgent(null)
    setAddedApps([])
    verifiedTenant = null
    setStorageTenant(null)
    workspace.setStorageTenant(null)
    restoreNewComposer = false
    workspace.clear()
  }
  const invalidateIdentity = () => {
    clearBrowserState()
    setIdentityInvalid(true)
    loftd.sessions.close()
  }
  const loadBrowserState = (tenant: string | null) => {
    if (identityLoaded() && verifiedTenant === tenant) return
    if (verifiedTenant !== null && verifiedTenant !== tenant) {
      invalidateIdentity()
      return
    }
    if (tenant !== null) placeRestored = false
    verifiedTenant = tenant
    setStorageTenant(tenant)
    workspace.setStorageTenant(tenant)
    draftValues = { ...readDrafts(tenant), ...draftValues }
    setDrafts(draftValues)
    writeDrafts(tenant, draftValues)
    setPreferredAgent(preferredAgent() ?? readWorkspaceStorage(tenant, DEFAULT_AGENT_KEY))
    if (preferredAgent() !== null) writeWorkspaceStorage(tenant, DEFAULT_AGENT_KEY, preferredAgent())
    const pinned = [...new Set([...readAddedApps(tenant), ...addedApps()])]
    setAddedApps(pinned)
    writeAddedApps(tenant, pinned)
    storedPlace = readPlace(tenant)
    setIdentityLoaded(true)
  }
  const pollStatus = async () => {
    if (!mounted || pollingStatus || signingOut || untrack(identityInvalid)) return
    pollingStatus = true
    try {
      const next = await loftd.status.get()
      if (!mounted || signingOut) return
      loadBrowserState(next.account?.tenant || null)
      setStatus(next)
      setStatusError(false)
    } catch (error) {
      if (!mounted || signingOut) return
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) invalidateIdentity()
      else setStatusError(true)
    } finally {
      pollingStatus = false
    }
  }
  useTrackedEffect(() => identityInvalid(), (invalid) => {
    if (!invalid) void pollStatus()
  })
  useInterval(pollStatus, 15_000)

  const delayedPhase = useDelayedValue(() => state.phase, (phase) => phase === "live" || phase === "connecting", 3000, 400)

  const shownView = () => (viewShown() ? view() : null)
  const hideView = () => {
    setViewShown(false)
    viewOpener = undefined
  }
  const closeView = (restoreFocus: boolean) => {
    if (!view()) return
    const wasShown = viewShown()
    setView(null)
    setViewShown(false)
    setViewAgent(null)
    if (!restoreFocus || !wasShown) {
      viewOpener = undefined
      return
    }
    const target = viewOpener?.isConnected ? viewOpener : tasksButton
    viewOpener = undefined
    queueMicrotask(() => target?.focus())
  }
  const openView = (destination: WorkspaceDestination, agent: string | null, opener?: HTMLElement) => {
    if (opener) placeTouched = true
    if (opener) viewOpener = opener
    setViewAgent(agent)
    setView(destination)
    setViewShown(true)
    if (destination === "settings") workspace.refreshAccounts()
    if (drawerOpen()) setDrawerOpen(false)
  }
  const openTask = (id: string) => {
    restoreNewComposer = false
    placeTouched = true
    hideView()
    workspace.open(id)
  }

  useDocumentEvent("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return
    if (drawerOpen() || (sideOpen() && layout().sideMode === "sheet")) return
    if (!shownView()) return
    queueMicrotask(() => {
      if (!event.defaultPrevented) closeView(true)
    })
  })

  const saveDefaultAgent = (name: string) => {
    setPreferredAgent(name)
    writeWorkspaceStorage(verifiedTenant, DEFAULT_AGENT_KEY, name)
  }
  const agentChoices = () => state.agents.map((agent) => ({ value: agent.name, label: agent.label }))
  const defaultAgent = () => state.agents.find((a) => a.name === preferredAgent()) ?? state.agents.find((a) => a.default) ?? state.agents[0]
  const active = createMemo(() => state.sessions.find((s) => s.id === state.activeId) ?? null)

  const place = (): Place | null => {
    const destination = shownView()
    const session = active()
    if (session === null) return destination === null ? null : { task: null, agent: null, view: destination }
    return { task: session.id, agent: session.agent, view: destination }
  }
  useTrackedEffect(
    () => ({ loaded: state.sessionsLoaded, identified: identityLoaded(), invalid: identityInvalid(), tenant: storageTenant(), sessions: state.sessions, place: place() }),
    (next) => {
      if (!next.identified || signingOut || next.invalid) return
      if (!placeRestored) {
        if (!next.loaded) return
        placeRestored = true
        if (!placeTouched && next.place === null) {
          const saved = storedPlace
          const found = saved === null ? undefined : untrack(() => next.sessions.find((s) => s.id === saved.task && s.agent === saved.agent)?.id)
          if (found) workspace.open(found)
          if (saved?.view) openView(saved.view, null)
        }
        writePlace(next.tenant, untrack(place))
        return
      }
      writePlace(next.tenant, next.place)
    },
  )

  useDocumentEvent("visibilitychange", () => {
    if (document.visibilityState === "visible" && shownView() === "settings") workspace.refreshAccounts()
  })

  useDocumentEvent("submit", (event) => {
    const form = event.target
    if (form instanceof HTMLFormElement && form.action.endsWith(LOGOUT_PATH)) {
      signingOut = true
      writePlace(verifiedTenant, null)
      clearBrowserState()
      setIdentityInvalid(true)
      loftd.sessions.close()
    }
  })

  const activeAgent = () => {
    const name = active()?.agent ?? state.pendingNew?.agent ?? draftAgent() ?? defaultAgent()?.name
    return state.agents.find((a) => a.name === name)
  }
  const agentLabel = () => activeAgent()?.label ?? "Loft"
  const signInAgent = () => {
    const agent = activeAgent()
    return agent?.signIn === "user" && (agent.needsSignIn === true || vaultNeedsYou(state, agent.name)) ? agent : undefined
  }
  const activeView = () => (state.activeId ? state.views[state.activeId] : undefined)
  const running = () => Boolean(activeView()?.running || active()?.busy)
  const anyBusy = () => state.sessions.some((s) => s.busy)
  const draftKey = () => state.activeId ?? NEW_TASK
  const draftFor = (key: string) => drafts()[key] ?? emptyDraft
  const currentDraftFor = (key: string) => draftValues[key] ?? emptyDraft
  const draft = () => draftFor(draftKey())
  const setDraftFor = (key: string, value: Draft, epoch = storageEpoch) => {
    if (epoch !== storageEpoch || !mounted || signingOut || identityInvalid()) return
    draftValues = {
      ...draftValues,
      [key]: { text: value.text, attachments: [...value.attachments], quotes: [...(value.quotes ?? [])] },
    }
    setDrafts(draftValues)
    writeDrafts(verifiedTenant, draftValues)
  }
  const setDraft = (value: Draft) => setDraftFor(draftKey(), value)
  const addDraftAttachment = (key: string, path: string, epoch = storageEpoch) => {
    const current = currentDraftFor(key)
    if (!current.attachments.includes(path)) setDraftFor(key, { ...current, attachments: [...current.attachments, path] }, epoch)
  }
  const taskFiles = () => {
    const session = activeView()
    return session ? savedFiles(workItems(session.items)) : []
  }
  const focusComposer = () => composerElement?.focus()

  const restoreSideFocus = () => {
    if (layout().sideMode === "inline" && document.activeElement?.closest('[data-panel="side"], [data-slot="resizable-handle"]')) sideToggle?.focus()
  }
  const toggleSide = (open: boolean) => {
    if (open === sideOpen()) return
    if (!open) restoreSideFocus()
    setSideAnimating(true)
    setSideOpen(open)
    afterMotion(() => setSideAnimating(false), 240)
  }
  const openSide = (tab: SideTab) => {
    setSideTab(tab)
    toggleSide(true)
  }
  const takeDesktop = async () => {
    if (desktopWaking()) return
    openSide("desktop")
    setDesktopWaking(true)
    setDesktopError(null)
    try {
      await loftd.desktop.wake()
      if (!mounted) return
      setDesktopAttempt((attempt) => attempt + 1)
      setDesktopWanted(true)
    } catch {
      if (mounted) setDesktopError("Couldn't start the desktop. Try again.")
    } finally {
      if (mounted) setDesktopWaking(false)
    }
  }
  const handBackDesktop = () => {
    setDesktopWanted(false)
    setDesktopControl("watching")
    setDesktopAttempt((attempt) => attempt + 1)
  }
  const taskTabs = () => tabs[draftKey()] ?? { files: [], active: TASK_TAB }
  const updateTabs = (change: (current: { files: string[]; active: string }) => void) => {
    const key = draftKey()
    setTabs((all) => {
      all[key] ??= { files: [], active: TASK_TAB }
      change(all[key])
    })
  }
  const openFile = (path: string) =>
    updateTabs((current) => {
      if (!current.files.includes(path)) current.files.push(path)
      current.active = path
    })
  const closeFile = (path: string) =>
    updateTabs((current) => {
      const index = current.files.indexOf(path)
      if (index < 0) return
      current.files.splice(index, 1)
      if (current.active === path) current.active = current.files[Math.min(index, current.files.length - 1)] ?? TASK_TAB
    })
  const showInFiles = (path: string) => {
    setHighlightFile(path)
    setHighlightAttempt((attempt) => attempt + 1)
    openSide("files")
  }
  const showTaskTab = () =>
    updateTabs((current) => {
      current.active = TASK_TAB
    })
  const askToRevise = (path: string) => {
    showTaskTab()
    const current = draft()
    if (!current.attachments.includes(path)) {
      setDraft({ text: current.text, attachments: [...current.attachments, path], quotes: current.quotes })
    }
    focusComposer()
  }
  const citeInComposer = (cite: CiteSelection) => {
    showTaskTab()
    const current = draft()
    setDraft({
      text: current.text,
      attachments: current.attachments,
      quotes: [...(current.quotes ?? []), { text: cite.excerpt, source: cite.path }],
    })
    focusComposer()
  }
  const commands = () => {
    const session = activeView()
    if (session && session.commands.length > 0) return session.commands
    const agent = activeAgent()
    return (agent && state.commands[agent.name]) || []
  }
  const fillDraft = (text: string) => {
    hideView()
    showTaskTab()
    setDraft({ ...draft(), text })
    queueMicrotask(() => composerElement?.focus())
  }
  const useSkill = (command: AvailableCommand) => {
    const text = draft().text
    fillDraft(`/${command.name} ${skillIn(text, commands()) ? withoutSkill(text) : text}`)
  }
  const apps = createMemo(() => marketplaceApps(status()?.connectors))
  const setAppAdded = (app: CatalogApp, added: boolean) => {
    const next = added ? [...addedApps(), app.id] : addedApps().filter((id) => id !== app.id)
    setAddedApps(next)
    writeAddedApps(verifiedTenant, next)
  }
  const toolApps = {
    get added() {
      return apps().filter((app) => addedApps().includes(app.id))
    },
    onBrowse: (opener: HTMLElement | undefined) => openView("connectors", null, opener),
  }
  const send = (id: string, prompt: Prompt) => {
    if (pendingPermission(state.views[id])) return workspace.redirect(id, prompt)
    return workspace.prompt(id, prompt)
  }
  const startTask = (prompt: Prompt) => {
    const agent = activeAgent()
    if (!agent || state.phase !== "live") return false
    const original = draftValues[NEW_TASK] ?? emptyDraft
    const epoch = storageEpoch
    placeTouched = true
    restoreNewComposer = document.activeElement === composerElement
    const started = workspace.start(agent.name, prompt, () => untrack(() => {
      if (epoch === storageEpoch && (draftValues[NEW_TASK] ?? emptyDraft) === original) setDraftFor(NEW_TASK, emptyDraft, epoch)
    }))
    if (!started) restoreNewComposer = false
    return started
  }

  const taskContent = (
    <>
      <Show when={state.newTaskError}>
        {(message) => <ErrorNotice class="mx-6 mt-2" message={message()} />}
      </Show>
      <Show when={signInAgent()}>
        {(agent) => (
          <div class="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-6 pt-2 text-xs text-ink-muted">
            <Icon name="lock" class="size-3.5 text-ink-subtle" />
            <p class="min-w-0 flex-1 truncate">Sign in to {agent().label} to continue</p>
            <BaseButton
              class="ui-button-frame ui-btn-secondary inline-flex h-6 items-center rounded-lg px-2 text-xs font-medium select-none"
              onClick={(event) => openView("settings", agent().name, event.currentTarget)}
            >
              Sign in
            </BaseButton>
          </div>
        )}
      </Show>
      <Show when={active()?.historyPending && !signInAgent()}>
        <div class="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-6 pt-2 text-xs text-ink-muted">
          <Show when={activeView()?.actionError} fallback={<><Spinner class="size-3.5" /> <span>Opening saved task…</span></>}>
            <p class="flex-1">Saved task hasn’t opened yet.</p>
            <Button size="xs" onClick={() => { const id = state.activeId; if (id) workspace.retryAttach(id) }}>Open again</Button>
          </Show>
        </div>
      </Show>
      <Show
        when={state.activeId}
        keyed
        fallback={
          <Show
            when={state.pendingNew === null}
            fallback={
              <Show when={!signInAgent()}>
                <div class="flex flex-1 items-center justify-center">
                  <Spinner class="text-ink-subtle" label="Starting task" />
                </div>
              </Show>
            }
          >
            <Welcome
              modelPicker={
                <Show when={state.agents.length > 1}>
                  <ChoiceSelect label="Model or agent" items={agentChoices()} value={activeAgent()?.name ?? ""} onValueChange={setDraftAgent} />
                </Show>
              }
              agent={agentLabel()}
              commands={commands()}
              apps={toolApps}
              draft={draftFor(NEW_TASK)}
              currentDraft={() => currentDraftFor(NEW_TASK)}
              onDraft={(value) => setDraftFor(NEW_TASK, value)}
              onAddAttachment={(path) => addDraftAttachment(NEW_TASK, path)}
              onSend={startTask}
              canSend={state.phase === "live" && activeAgent() !== undefined}
              composerRef={(element) => {
                composerElement = element
              }}
            />
          </Show>
        }
      >
        {(id) => {
          const epoch = storageEpoch
          return (
            <Show when={state.views[id]}>
              {(open) => (
                    <Conversation
                      view={open()}
                      agent={agentLabel()}
                      running={running()}
                      draft={draftFor(id)}
                      currentDraft={() => currentDraftFor(id)}
                      onDraft={(value) => setDraftFor(id, value, epoch)}
                      onAddAttachment={(path) => addDraftAttachment(id, path, epoch)}
                      awaitingApproval={pendingPermission(open()) !== null}
                      canSend={state.phase === "live" && !active()?.historyPending}
                      onSend={(prompt) => epoch === storageEpoch && send(id, prompt)}
                      onCancel={() => workspace.cancel(id)}
                      onAnswer={(requestId, optionId) => workspace.answer(id, requestId, optionId)}
                      onConfigure={(configId, value) => workspace.configure(id, configId, value)}
                      onUnqueue={(key) => workspace.unqueue(id, key)}
                      onSendQueued={(key) => workspace.sendQueued(id, key)}
                      onRetry={() => workspace.retry(id)}
                      onClearActionError={() => workspace.clearActionError(id)}
                      onOpenFile={openFile}
                      onWatch={() => openSide("desktop")}
                      commands={commands()}
                      apps={toolApps}
                      takeover={desktopControl() === "held"}
                      onHandBack={handBackDesktop}
                      onTakeControl={() => void takeDesktop()}
                      onAnswerQuestion={(text) => workspace.prompt(id, { text, attachments: [] })}
                      onContinue={() => workspace.continueTask(id)}
                      composerRef={(element) => {
                        composerElement = element
                        if (restoreNewComposer) {
                          restoreNewComposer = false
                          queueMicrotask(() => { if (document.activeElement === document.body && element.isConnected) element.focus() })
                        }
                      }}
                    />
              )}
            </Show>
          )
        }}
      </Show>
    </>
  )

  const banner = (
    <Show when={delayedPhase() === "reconnecting" || delayedPhase() === "offline"} fallback={
      <Show when={statusError()}>
        <output class="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2 text-xs text-ink-muted">
          <span class="min-w-0 flex-1">Couldn't check workspace status.</span>
          <Button size="xs" variant="secondary" onClick={() => void pollStatus()}>Try again</Button>
        </output>
      </Show>
    }>
      <output class="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2 text-xs text-ink-muted">
        <Show
          when={delayedPhase() === "offline"}
          fallback={<span class="min-w-0 flex-1 truncate">Reconnecting to your workspace… Your draft is safe.</span>}
        >
          <span class="min-w-0 flex-1 truncate">You're offline. Your draft is safe and work will resume once you're back.</span>
          <Button size="xs" variant="secondary" onClick={() => workspace.reconnect()}>
            Reconnect
          </Button>
        </Show>
      </output>
    </Show>
  )

  const drawerLeading = (
    <span
      class="contents"
      ref={(element: HTMLSpanElement) => {
        tasksButton = element.querySelector("button") ?? undefined
      }}
    >
      <IconButton icon="menu" label="Show tasks" size="sm" onClick={() => setDrawerOpen(true)} />
    </span>
  )

  const viewTab = createMemo((): ViewTab | undefined => {
    const destination = view()
    if (destination === "settings")
      return {
        label: "Settings",
        get body() {
          return (
            <Settings
              defaultAgentPicker={
                <Show when={state.agents.length > 1}>
                  <section aria-label="Task defaults" class="mt-8">
                    <h2 class="text-sm font-medium text-ink">Default agent for new tasks</h2>
                    <ChoiceSelect label="Default agent" items={agentChoices()} value={defaultAgent()?.name ?? ""} onValueChange={saveDefaultAgent} />
                  </section>
                </Show>
              }
              account={status()?.account}
              agents={state.agents}
              signIn={state.signIn}
              vaults={state.vaults}
              prompts={state.signInPrompts}
              sessions={state.sessions}
              onAccountAction={(agent, action) => workspace.accountAction(agent, action)}
              agent={viewAgent()}
              onSignInAgain={(agent) => void workspace.signInAgain(agent)}
              onMethod={(agent, methodId) => workspace.signIn(agent, methodId)}
              onTerminal={(agent) => workspace.signInTerminalStarted(agent)}
              onTerminalFailed={(agent) => workspace.signInTerminalFailed(agent)}
              onAnswer={(requestId, action) => workspace.answerSignIn(requestId, action)}
            />
          )
        },
      }
    if (destination === "routines")
      return {
        label: "Routines",
        get body() {
          return <Routines api={loftd.routines} onPrepare={(instruction) => {
            setDraftAgent(null)
            restoreNewComposer = false
            workspace.clear()
            hideView()
            showTaskTab()
            setDraftFor(NEW_TASK, { ...draftFor(NEW_TASK), text: withPrompt(draftFor(NEW_TASK).text, instruction) })
            queueMicrotask(() => composerElement?.focus())
          }} />
        },
      }
    if (destination === "connectors")
      return {
        label: "Marketplace",
        get body() {
          return (
            <Marketplace
              apps={apps()}
              agent={agentLabel()}
              commands={commands()}
              added={addedApps()}
              onAdded={setAppAdded}
              onUseApp={(app, idea) => fillDraft(withPrompt(draft().text, appPrompt(app, idea)))}
              onUseSkill={useSkill}
              onSignIn={() => void takeDesktop()}
            />
          )
        },
      }
    return undefined
  })

  const main = (
    <Panel>
      {banner}
      <MainTabs
        title={active()?.title ?? "New task"}
        files={taskTabs().files}
        active={shownView() ? VIEW_TAB : taskTabs().active}
        view={viewTab()}
        leading={layout().railMode === "drawer" ? drawerLeading : undefined}
        onActive={(tab) => {
          if (tab === VIEW_TAB) {
            setViewShown(true)
            return
          }
          hideView()
          updateTabs((current) => {
            current.active = tab
          })
        }}
        onClose={closeFile}
        onCloseView={() => closeView(true)}
        onShowInFiles={showInFiles}
        onAskToRevise={askToRevise}
        onCite={citeInComposer}
        task={taskContent}
        actions={
          <>
            <Show when={activeAgent() && !activeAgent()?.default}>
              <Badge>{agentLabel()}</Badge>
            </Show>
            <IconButton
              icon="panelRight"
              ref={(element) => { sideToggle = element }}
              visibleLabel="Files & desktop"
              label={sideOpen() ? "Hide desktop and files" : "Show desktop and files"}
              size="sm"
              onClick={() => toggleSide(!sideOpen())}
            />
          </>
        }
      />
    </Panel>
  )

  const sidebar = (onOpen: (id: string) => void) => (
    <Sidebar
      agents={state.agents}
      sessions={state.sessions}
      activeId={shownView() ? null : state.activeId}
      view={shownView()}
      drafting={shownView() === null && state.activeId === null}
      status={status()}
      phase={state.phase}
      statusOf={(session) => statusOf(state, session)}
      needsYouReason={(session) => needsYouReason(state, session)}
      settled={(session) => Boolean(state.settled[session.id])}
      onOpen={onOpen}
      onSettle={(id) => workspace.settle(id)}
      onUnsettle={(id) => workspace.unsettle(id)}
      onOpenView={(destination, opener) => openView(destination, null, opener)}
      onReconnect={() => workspace.reconnect()}
      onNew={() => {
        placeTouched = true
        hideView()
        setDraftAgent(null)
        restoreNewComposer = false
        workspace.clear()
      }}
    />
  )

  const sidePane = (
    <SidePane
      open={sideOpen()}
      tab={sideTab()}
      onTab={setSideTab}
      onClose={() => toggleSide(false)}
      agent={agentLabel()}
      agentBusy={anyBusy()}
      highlightFile={highlightFile()}
      highlightAttempt={highlightAttempt()}
      onOpenFile={openFile}
      desktopWanted={desktopWanted()}
      desktopAttempt={desktopAttempt()}
      desktopControl={desktopControl()}
      desktopWaking={desktopWaking()}
      desktopError={desktopError()}
      onTakeDesktop={() => void takeDesktop()}
      onHandBackDesktop={handBackDesktop}
      onViewerControl={setDesktopControl}
      taskFiles={taskFiles()}
    />
  )

  const sheet = (
    <Dialog open={sideOpen()} onOpenChange={(open) => toggleSide(open)}>
      <DialogBackdrop class="ui-dialog-backdrop fixed inset-0 z-30 bg-scrim" />
      <DialogContent
        keepMounted
        class="ui-sheet-end fixed inset-y-0 end-0 start-auto z-40 m-0 flex w-[min(92vw,28rem)] flex-col border-s border-line bg-surface"
      >
        <DialogTitle class="sr-only">Workspace panel</DialogTitle>
        {sidePane}
      </DialogContent>
    </Dialog>
  )

  const tasksDrawer = (
    <Dialog open={drawerOpen()} onOpenChange={(open) => setDrawerOpen(open)}>
      <DialogBackdrop class="ui-dialog-backdrop fixed inset-0 z-30 bg-scrim" />
      <DialogContent class="ui-drawer-start fixed inset-y-0 start-0 end-auto z-40 m-0 flex w-64 flex-col border-e border-line bg-canvas">
        <DialogTitle class="sr-only">Tasks</DialogTitle>
        {sidebar((id) => {
          openTask(id)
          setDrawerOpen(false)
        })}
      </DialogContent>
    </Dialog>
  )

  return (
    <Show when={!identityInvalid()} fallback={
      <main class="grid min-h-dvh place-items-center bg-canvas px-6">
        <ErrorNotice message="Your workspace connection needs a new sign-in." actions={<Button variant="secondary" onClick={() => window.location.reload()}>Reload workspace</Button>} />
      </main>
    }>
    <div class="flex h-full bg-canvas">
      <Show when={layout().railMode === "inline"}>{sidebar(openTask)}</Show>
      <Show when={layout().railMode === "drawer"}>{tasksDrawer}</Show>
      <div class={cls("flex min-h-0 min-w-0 flex-1 p-2", layout().railMode === "inline" && "ps-0")}>
        <Show
          when={layout().sideMode === "inline"}
          fallback={
            <>
              {main}
              {sheet}
            </>
          }
        >
          <SplitView
            sideOpen={sideOpen()}
            animating={sideAnimating()}
            onSideOpenChange={(open) => { if (!open) restoreSideFocus(); setSideOpen(open) }}
            sideLabel="workspace panel"
            main={main}
            side={<Panel>{sidePane}</Panel>}
          />
        </Show>
      </div>
    </div>
    </Show>
  )
}
