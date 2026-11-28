import type { WorkspaceStatus } from "@loftbox/shared/api"
import { useInterval, useTimeout } from "@loftbox/shared/effects"
import { stubsOf } from "@loftbox/shared/stub"
import { Badge } from "@loftbox/shared/ui/badge"
import { IconButton } from "@loftbox/shared/ui/button"
import { Spinner } from "@loftbox/shared/ui/icon"
import { SplitView } from "@loftbox/shared/ui/split"
import { StubNotice } from "@loftbox/shared/ui/stub-notice"
import { createMemo, createSignal, createStore, Show } from "solid-js"
import { useLoftd } from "./loftd-context.ts"
import { attentionOf, createWorkspace, pendingPermission, type Prompt } from "./state/workspace.ts"
import { Conversation, type Draft, emptyDraft, Welcome } from "./views/conversation.tsx"
import { type SideTab, SidePane } from "./views/side-pane.tsx"
import { MainTabs, TASK_TAB } from "./views/main-tabs.tsx"
import { Sidebar } from "./views/sidebar.tsx"

const NEW_TASK = "new"

export function App() {
  const loftd = useLoftd()
  const workspace = createWorkspace(loftd.sessions)
  const { state } = workspace
  const [sideOpen, setSideOpen] = createSignal(false)
  const [sideAnimating, setSideAnimating] = createSignal(false)
  const [tabs, setTabs] = createStore<Record<string, { files: string[]; active: string }>>({})
  const [desktopControl, setDesktopControl] = createSignal(false)
  const settle = useTimeout()
  const [sideTab, setSideTab] = createSignal<SideTab>("desktop")
  const [highlightFile, setHighlightFile] = createSignal<string | null>(null)
  const [status, setStatus] = createSignal<WorkspaceStatus | null>(null)
  const [draftAgent, setDraftAgent] = createSignal<string | null>(null)
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const pollStatus = () => {
    void loftd.status.get().then(setStatus)
  }
  pollStatus()
  useInterval(pollStatus, 15_000)

  const defaultAgent = () => state.agents.find((a) => a.default) ?? state.agents[0]
  const active = createMemo(() => state.sessions.find((s) => s.id === state.activeId) ?? null)
  const activeAgent = () => {
    const name = active()?.agent ?? state.pendingNew?.agent ?? draftAgent() ?? defaultAgent()?.name
    return state.agents.find((a) => a.name === name)
  }
  const agentLabel = () => activeAgent()?.label ?? "Loft"
  const activeView = () => (state.activeId ? state.views[state.activeId] : undefined)
  const running = () => Boolean(activeView()?.running || active()?.busy)
  const anyBusy = () => state.sessions.some((s) => s.busy)
  const draftKey = () => state.activeId ?? NEW_TASK
  const draft = () => drafts[draftKey()] ?? emptyDraft
  const setDraft = (value: Draft) => {
    const key = draftKey()
    setDrafts((all) => {
      all[key] = { text: value.text, attachments: [...value.attachments] }
    })
  }

  const toggleSide = (open: boolean) => {
    if (open === sideOpen()) return
    setSideAnimating(true)
    setSideOpen(open)
    settle(() => setSideAnimating(false), 240)
  }
  const openSide = (tab: SideTab) => {
    setSideTab(tab)
    toggleSide(true)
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
  const commands = () => {
    const view = activeView()
    if (view && view.commands.length > 0) return view.commands
    const agent = activeAgent()
    return (agent && state.commands[agent.name]) || []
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
      <Show
        when={state.activeId ? activeView() : undefined}
        fallback={
          <Show
            when={state.pendingNew === null}
            fallback={
              <div class="flex flex-1 items-center justify-center">
                <Spinner class="text-ink-subtle" label="Starting task" />
              </div>
            }
          >
            <Welcome
              agent={agentLabel()}
              commands={commands()}
              draft={draft()}
              onDraft={setDraft}
              onSend={(prompt) => {
                const agent = activeAgent()
                if (agent) workspace.start(agent.name, prompt)
              }}
            />
          </Show>
        }
      >
        {(view) => (
          <Conversation
            view={view()}
            agent={agentLabel()}
            running={running()}
            draft={draft()}
            onDraft={setDraft}
            awaitingApproval={pendingPermission(view()) !== null}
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
            takeover={desktopControl()}
            onHandBack={() => setDesktopControl(false)}
            onTakeControl={() => {
              setDesktopControl(true)
              openSide("desktop")
            }}
          />
        )}
      </Show>
    </>
  )

  const main = (
    <div class="flex min-h-0 flex-1 flex-col bg-surface">
      <MainTabs
        title={active()?.title ?? "New task"}
        files={taskTabs().files}
        active={taskTabs().active}
        onActive={(tab) =>
          updateTabs((current) => {
            current.active = tab
          })
        }
        onClose={closeFile}
        onShowInFiles={showInFiles}
        task={taskContent}
        actions={
          <>
            <Show when={activeAgent() && !activeAgent()?.default}>
              <Badge>{agentLabel()}</Badge>
            </Show>
            <StubNotice stubs={stubsOf(loftd)} />
            <Show when={!sideOpen()}>
              <IconButton icon="panelRight" label="Show desktop and files" size="sm" onClick={() => toggleSide(true)} />
            </Show>
          </>
        }
      />
    </div>
  )

  return (
    <div class="flex h-full bg-canvas">
      <Sidebar
        agents={state.agents}
        sessions={state.sessions}
        activeId={state.activeId}
        drafting={state.activeId === null}
        status={status()}
        attentionOf={(session) => attentionOf(state, session)}
        onOpen={(id) => workspace.open(id)}
        onNew={(agent) => {
          setDraftAgent(agent)
          workspace.clear()
        }}
      />
      <SplitView
        sideOpen={sideOpen()}
        animating={sideAnimating()}
        onSideOpenChange={setSideOpen}
        sideLabel="workspace panel"
        main={main}
        side={
          <SidePane
            tab={sideTab()}
            onTab={setSideTab}
            onClose={() => toggleSide(false)}
            agent={agentLabel()}
            agentBusy={anyBusy()}
            highlightFile={highlightFile()}
            onOpenFile={openFile}
            control={desktopControl()}
            onControl={setDesktopControl}
          />
        }
      />
    </div>
  )
}
