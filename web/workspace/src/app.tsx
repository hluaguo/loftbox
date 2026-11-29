import type { AvailableCommand } from "@agentclientprotocol/sdk"
import type { DesktopControlPhase, WorkspaceStatus } from "@loftbox/shared/api"
import { useDelayedValue, useDocumentEvent, useInterval, useTimeout, useTrackedEffect } from "@loftbox/shared/effects"
import { Badge } from "@loftbox/shared/ui/badge"
import { Button, IconButton } from "@loftbox/shared/ui/button"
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
import { savedFiles, type WorkItem } from "./views/activity.tsx"
import { Conversation, type Draft, emptyDraft, Welcome } from "./views/conversation.tsx"
import type { CiteSelection } from "./views/file-preview.tsx"
import { type SideTab, SidePane } from "./views/side-pane.tsx"
import { MainTabs, TASK_TAB, VIEW_TAB } from "./views/main-tabs.tsx"
import { skillIn, withoutSkill } from "./views/tools-menu.tsx"
import { Settings } from "./views/settings.tsx"
import { Marketplace } from "./views/marketplace.tsx"
import { Sidebar, type WorkspaceDestination } from "./views/sidebar.tsx"

const NEW_TASK = "new"
const DRAFTS_KEY = "loftbox:drafts:v1"
const PLACE_KEY = "loftbox:place:v1"
const DEFAULT_AGENT_KEY = "loftbox:default-agent:v1"

function readDefaultAgent() {
  try {
    return localStorage.getItem(DEFAULT_AGENT_KEY)
  } catch {
    return null
  }
}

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

function readDrafts(): Record<string, Draft> {
  if (typeof localStorage === "undefined") return {}
  try {
    const raw = localStorage.getItem(DRAFTS_KEY)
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

function writeDrafts(drafts: Record<string, Draft>): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts))
  } catch (error) {
    void error
  }
}

function workItems(items: readonly TimelineItem[]): WorkItem[] {
  return items.filter((item): item is WorkItem => item.kind === "tool" || item.kind === "thought")
}

function parsePlace(value: unknown): Place | null {
  if (typeof value !== "object" || value === null) return null
  const task = Reflect.get(value, "task")
  const agent = Reflect.get(value, "agent")
  const view = Reflect.get(value, "view")
  const destination = view === "settings" || view === "connectors" ? view : null
  const id = typeof task === "string" && task.length > 0 ? task : null
  const owner = typeof agent === "string" && agent.length > 0 ? agent : null
  if (id === null && destination === null) return null
  if (id !== null && owner === null) return null
  return { task: id, agent: id === null ? null : owner, view: destination }
}

function readPlace(): Place | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(PLACE_KEY)
    if (raw === null) return null
    return parsePlace(JSON.parse(raw))
  } catch (error) {
    void error
    return null
  }
}

function writePlace(place: Place | null): void {
  if (typeof localStorage === "undefined") return
  try {
    if (place === null) localStorage.removeItem(PLACE_KEY)
    else localStorage.setItem(PLACE_KEY, JSON.stringify(place))
  } catch (error) {
    void error
  }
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
  const afterMotion = useTimeout()
  const [sideTab, setSideTab] = createSignal<SideTab>("desktop")
  const [highlightFile, setHighlightFile] = createSignal<string | null>(null)
  const [status, setStatus] = createSignal<WorkspaceStatus | null>(null)
  const [draftAgent, setDraftAgent] = createSignal<string | null>(null)
  const [drafts, setDrafts] = createSignal<Record<string, Draft>>(readDrafts())
  const [view, setView] = createSignal<WorkspaceDestination | null>(null)
  const [viewShown, setViewShown] = createSignal(false)
  const [addedApps, setAddedApps] = createSignal<readonly string[]>(readAddedApps())
  const [viewAgent, setViewAgent] = createSignal<string | null>(null)
  let tasksButton: HTMLButtonElement | undefined
  let viewOpener: HTMLElement | undefined
  let composerElement: HTMLTextAreaElement | undefined
  const pollStatus = async () => {
    const next = await loftd.status.get()
    setStatus(next)
  }
  void pollStatus()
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
    if (opener) viewOpener = opener
    setViewAgent(agent)
    setView(destination)
    setViewShown(true)
    if (drawerOpen()) setDrawerOpen(false)
  }
  const openTask = (id: string) => {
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

  const [preferredAgent, setPreferredAgent] = createSignal(readDefaultAgent())
  const saveDefaultAgent = (name: string) => {
    setPreferredAgent(name)
    try {
      localStorage.setItem(DEFAULT_AGENT_KEY, name)
    } catch {
      return
    }
  }
  const agentChoices = () => state.agents.map((agent) => ({ value: agent.name, label: agent.label }))
  const defaultAgent = () => state.agents.find((a) => a.name === preferredAgent()) ?? state.agents.find((a) => a.default) ?? state.agents[0]
  const active = createMemo(() => state.sessions.find((s) => s.id === state.activeId) ?? null)

  const storedPlace = readPlace()
  let placeRestored = false
  const place = (): Place | null => {
    const destination = shownView()
    const session = active()
    if (session === null) return destination === null ? null : { task: null, agent: null, view: destination }
    return { task: session.id, agent: session.agent, view: destination }
  }
  useTrackedEffect(
    () => ({ loaded: state.sessionsLoaded, sessions: state.sessions, place: place() }),
    (next) => {
      if (!placeRestored) {
        if (!next.loaded) return
        placeRestored = true
        const found = storedPlace === null ? undefined : next.sessions.find((s) => s.id === storedPlace.task && s.agent === storedPlace.agent)
        if (found) workspace.open(found.id)
        if (storedPlace?.view) openView(storedPlace.view, null)
        writePlace(untrack(place))
        return
      }
      writePlace(next.place)
    },
  )

  useDocumentEvent("submit", (event) => {
    const form = event.target
    if (form instanceof HTMLFormElement && form.action.endsWith(LOGOUT_PATH)) writePlace(null)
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
  const draft = () => drafts()[draftKey()] ?? emptyDraft
  const setDraft = (value: Draft) => {
    const key = draftKey()
    const next: Record<string, Draft> = {
      ...drafts(),
      [key]: { text: value.text, attachments: [...value.attachments], quotes: [...(value.quotes ?? [])] },
    }
    setDrafts(next)
    writeDrafts(next)
  }
  const taskFiles = () => {
    const session = activeView()
    return session ? savedFiles(workItems(session.items)) : []
  }
  const focusComposer = () => composerElement?.focus()

  const toggleSide = (open: boolean) => {
    if (open === sideOpen()) return
    setSideAnimating(true)
    setSideOpen(open)
    afterMotion(() => setSideAnimating(false), 240)
  }
  const openSide = (tab: SideTab) => {
    setSideTab(tab)
    toggleSide(true)
  }
  const takeDesktop = () => {
    setDesktopAttempt((attempt) => attempt + 1)
    setDesktopWanted(true)
    openSide("desktop")
  }
  const handBackDesktop = () => {
    setDesktopWanted(false)
    setDesktopControl("watching")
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
    writeAddedApps(next)
  }
  const toolApps = {
    get added() {
      return apps().filter((app) => addedApps().includes(app.id))
    },
    onBrowse: (opener: HTMLElement | undefined) => openView("connectors", null, opener),
  }
  const send = (prompt: Prompt) => {
    const id = state.activeId
    if (!id) return
    if (pendingPermission(state.views[id])) workspace.redirect(id, prompt)
    else workspace.prompt(id, prompt)
  }
  const withActive = (run: (id: string) => void) => () => {
    const id = state.activeId
    if (id) run(id)
  }

  const taskContent = (
    <>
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
      <Show
        when={state.activeId ? activeView() : undefined}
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
              draft={draft()}
              onDraft={setDraft}
              onSend={(prompt) => {
                const agent = activeAgent()
                if (agent) workspace.start(agent.name, prompt)
              }}
              composerRef={(element) => {
                composerElement = element
              }}
            />
          </Show>
        }
      >
        {(session) => (
          <Show when={state.activeId} keyed>
            <Conversation
              view={session()}
              agent={agentLabel()}
              running={running()}
              draft={draft()}
              onDraft={setDraft}
              awaitingApproval={pendingPermission(session()) !== null}
              onSend={send}
              onCancel={withActive((id) => workspace.cancel(id))}
              onAnswer={(requestId, optionId) => withActive((id) => workspace.answer(id, requestId, optionId))()}
              onConfigure={(configId, value) => withActive((id) => workspace.configure(id, configId, value))()}
              onUnqueue={(key) => withActive((id) => workspace.unqueue(id, key))()}
              onSendQueued={(key) => withActive((id) => workspace.sendQueued(id, key))()}
              onRetry={withActive((id) => workspace.retry(id))}
              onOpenFile={openFile}
              onWatch={() => openSide("desktop")}
              commands={commands()}
              apps={toolApps}
              takeover={desktopControl() === "held"}
              onHandBack={handBackDesktop}
              onTakeControl={takeDesktop}
              onAnswerQuestion={(text) => withActive((id) => workspace.prompt(id, { text, attachments: [] }))()}
              onContinue={withActive((id) => workspace.continueTask(id))}
              composerRef={(element) => {
                composerElement = element
              }}
            />
          </Show>
        )}
      </Show>
    </>
  )

  const banner = (
    <Show when={delayedPhase() === "reconnecting" || delayedPhase() === "offline"}>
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
              agent={viewAgent()}
              onSignInAgain={(agent) => void workspace.signInAgain(agent)}
              onMethod={(agent, methodId) => workspace.signIn(agent, methodId)}
              onTerminal={(agent) => workspace.signInTerminalStarted(agent)}
              onAnswer={(requestId, action) => workspace.answerSignIn(requestId, action)}
            />
          )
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
              onSignIn={takeDesktop}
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
        hideView()
        setDraftAgent(null)
        workspace.clear()
      }}
    />
  )

  const sidePane = () => (
    <SidePane
      tab={sideTab()}
      onTab={setSideTab}
      onClose={() => toggleSide(false)}
      agent={agentLabel()}
      agentBusy={anyBusy()}
      highlightFile={highlightFile()}
      onOpenFile={openFile}
      desktopWanted={desktopWanted()}
      desktopAttempt={desktopAttempt()}
      desktopControl={desktopControl()}
      onTakeDesktop={takeDesktop}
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
        {sidePane()}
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
            onSideOpenChange={setSideOpen}
            sideLabel="workspace panel"
            main={main}
            side={<Panel>{sidePane()}</Panel>}
          />
        </Show>
      </div>
    </div>
  )
}
