import { tenancyLabel, tenantLabel } from "../format.ts"
import type { AdminApi, AgentRow, SignInMode, TenantRow } from "../http.ts"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Icon } from "@loftbox/shared/ui/icon"
import { cls } from "@loftbox/shared/ui/cls"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import { createSignal, createStore, For, Show, untrack } from "solid-js"

const modes: readonly { readonly value: SignInMode; readonly label: string }[] = [
  { value: "gateway", label: "gateway" },
  { value: "user", label: "user" },
]

function signInMeaning(mode: SignInMode): string {
  return mode === "gateway" ? "The workspace pays with its own key." : "Each person signs in with their own account."
}

function SignInControl(props: {
  agent: AgentRow
  disabled: boolean
  onChange: (mode: SignInMode) => void
}) {
  return (
    <SegmentedControl
      aria-label={`Sign-in mode for ${props.agent.label}`}
      value={props.agent.policy.signIn}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value === "gateway" || value === "user") props.onChange(value)
      }}
      class={cls(
        "relative isolate inline-flex h-7 items-center gap-0.5 rounded-full bg-segmented-track p-0.5",
        props.disabled && "opacity-55",
      )}
    >
      <SegmentedControlIndicator class="absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-full border border-line bg-raised shadow-segmented transition-all duration-150 motion-reduce:transition-none" />
      <For each={modes}>
        {(mode) => (
          <SegmentedControlItem
            value={mode.value}
            class="h-6 rounded-full px-2.5 text-xs font-medium text-ink-muted transition-[color,background-color,transform] duration-150 hover:text-ink active:scale-[0.98] data-checked:text-ink data-disabled:cursor-default motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            {mode.label}
          </SegmentedControlItem>
        )}
      </For>
    </SegmentedControl>
  )
}

export function AgentsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [view, setView] = createStore<{ agents: AgentRow[] }>({ agents: [] })
  const [loaded, setLoaded] = createSignal(false)
  const [tenants, setTenants] = createSignal<readonly TenantRow[]>([])
  const [loadError, setLoadError] = createSignal(false)
  const [openName, setOpenName] = createSignal<string | null>(null)
  const [saving, setSaving] = createSignal<string | null>(null)
  const [rowError, setRowError] = createSignal<{ readonly name: string; readonly message: string } | null>(null)
  const [sheetPending, setSheetPending] = createSignal(false)
  const [sheetError, setSheetError] = createSignal<string | null>(null)
  const [addTarget, setAddTarget] = createSignal<string | null>(null)

  const load = async () => {
    try {
      const [agentsView, tenantList] = await Promise.all([api.agents(), api.tenants()])
      setView((current) => {
        current.agents = [...agentsView.agents]
      })
      setTenants(tenantList)
      setLoaded(true)
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }
  void load()

  const patchAgent = (name: string, change: (agent: AgentRow) => void) => {
    setView((current) => {
      const agent = current.agents.find((candidate) => candidate.name === name)
      if (agent) change(agent)
    })
  }

  const patchSignIn = (name: string, signIn: SignInMode) => {
    patchAgent(name, (agent) => {
      agent.policy.signIn = signIn
    })
  }

  const selected = () => view.agents.find((agent) => agent.name === openName()) ?? null

  const close = () => {
    setOpenName(null)
    setSheetError(null)
    setAddTarget(null)
  }

  const openAgent = (agent: AgentRow) => {
    setSheetError(null)
    setAddTarget(null)
    setOpenName(agent.name)
  }

  const saveSignIn = async (agent: AgentRow, signIn: SignInMode) => {
    const previous = agent.policy.signIn
    if (previous === signIn) return
    setRowError(null)
    setSaving(agent.name)
    patchSignIn(agent.name, signIn)
    try {
      const saved = await api.saveAgent(agent.name, { tenants: agent.policy.tenants, signIn })
      patchAgent(agent.name, (current) => {
        current.policy = saved.policy
      })
    } catch {
      patchSignIn(agent.name, previous)
      setRowError({ name: agent.name, message: `Couldn't save sign-in for ${agent.label}.` })
    } finally {
      setSaving(null)
    }
  }

  const tenantName = (id: string) => {
    const tenant = tenants().find((row) => row.id === id)
    return tenant ? tenantLabel(tenant) : id
  }

  const remaining = () => {
    const agent = selected()
    if (!agent) return []
    const claimed = new Set(agent.overrides.map((override) => override.tenant))
    return tenants().filter((tenant) => !claimed.has(tenant.id))
  }

  const remainingItems = (): readonly Choice[] =>
    remaining().map((tenant) => ({ value: tenant.id, label: tenantLabel(tenant) }))

  const addOverride = async (agent: AgentRow) => {
    const tenant = addTarget() ?? remaining()[0]?.id
    if (!tenant) return
    setSheetPending(true)
    setSheetError(null)
    try {
      const saved = await api.addOverride(agent.name, tenant, { enabled: true, signIn: agent.policy.signIn })
      patchAgent(agent.name, (current) => {
        current.overrides = [...saved.overrides]
      })
      setAddTarget(null)
    } catch {
      setSheetError(`Couldn't add the override for ${tenantName(tenant)}.`)
    } finally {
      setSheetPending(false)
    }
  }

  const removeOverride = async (agent: AgentRow, tenant: string) => {
    setSheetPending(true)
    setSheetError(null)
    try {
      await api.removeOverride(agent.name, tenant)
      patchAgent(agent.name, (current) => {
        current.overrides = current.overrides.filter((override) => override.tenant !== tenant)
      })
    } catch {
      setSheetError(`Couldn't remove the override for ${tenantName(tenant)}.`)
    } finally {
      setSheetPending(false)
    }
  }

  const columns: readonly Column<AgentRow>[] = [
    { key: "agent", header: "Agent", cell: (agent) => agent.label },
    {
      key: "signIn",
      header: "Sign-in",
      cell: (agent) => (
        <div>
          <SignInControl
            agent={agent}
            disabled={saving() === agent.name}
            onChange={(mode) => void saveSignIn(agent, mode)}
          />
          <span class="mt-1 block text-xs text-ink-muted">{signInMeaning(agent.policy.signIn)}</span>
          <Show when={rowError()}>
            {(error) => (
              <Show when={error().name === agent.name}>
                <RowError message={error().message} />
              </Show>
            )}
          </Show>
        </div>
      ),
    },
    {
      key: "tenants",
      header: "Tenants",
      cell: (agent) => <span class="text-ink-muted">{tenancyLabel(agent.policy.tenants)}</span>,
    },
  ]

  return (
    <Page title="Agents">
      <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load agents." onRetry={() => void load()} />}>
        <Show when={loaded()} fallback={<TableSkeleton label="Loading agents…" columns={3} />}>
          <Show when={view.agents.length > 0} fallback={<Empty icon="spark" message="No agents are installed." />}>
            <DataTable
              label="Agents"
              columns={columns}
              rows={view.agents}
              rowKey={(agent) => agent.name}
              openLabel={(agent) => `Open ${agent.label}`}
              onOpen={openAgent}
            />
          </Show>
        </Show>
      </Show>

      <Drawer
        side="end"
        open={selected() !== null}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DrawerBackdrop class="bg-scrim" />
        <DrawerContent class="flex h-full w-[min(92vw,28rem)] flex-col bg-raised shadow-pop">
          <Show when={selected()}>
            {(agent) => (
              <>
                <div class="flex items-start gap-3 border-b border-line px-5 py-4">
                  <div class="min-w-0 flex-1">
                    <DrawerTitle class="truncate text-base font-semibold text-ink">{agent().label}</DrawerTitle>
                    <div class="truncate text-xs text-ink-subtle">
                      {tenancyLabel(agent().policy.tenants)} · sign-in {agent().policy.signIn} · {signInMeaning(agent().policy.signIn)}
                    </div>
                  </div>
                  <DrawerClose
                    aria-label={`Close ${agent().label}`}
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-full"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
                  <section aria-label={`Tenant overrides for ${agent().label}`} class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Overrides</h3>
                    <Show
                      when={agent().overrides.length > 0}
                      fallback={<p class="text-xs text-ink-subtle">Every tenant follows the agent's sign-in mode.</p>}
                    >
                      <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                        <For each={agent().overrides}>
                          {(override) => (
                            <li class="flex items-center gap-3 bg-surface px-3 py-2.5">
                              <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                {tenantName(override.tenant)}
                              </span>
                              <span class="text-xs text-ink-subtle">
                                {override.enabled === false ? "Off" : override.signIn ?? agent().policy.signIn}
                              </span>
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={sheetPending()}
                                aria-label={`Remove override for ${tenantName(override.tenant)}`}
                                onClick={() => void removeOverride(agent(), override.tenant)}
                              >
                                Remove
                              </Button>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                    <Show
                      when={remaining().length > 0}
                      fallback={<p class="text-xs text-ink-subtle">Every tenant has an override.</p>}
                    >
                      <div class="flex items-end gap-2">
                        <div class="min-w-0 flex-1">
                          <div class="mb-1 text-xs text-ink-subtle">Add a tenant</div>
                          <ChoiceSelect
                            label={`Tenant to override for ${agent().label}`}
                            items={remainingItems()}
                            value={addTarget() ?? remaining()[0]?.id ?? ""}
                            onValueChange={setAddTarget}
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={sheetPending()}
                          onClick={() => void addOverride(agent())}
                        >
                          Add override
                        </Button>
                      </div>
                    </Show>
                    <Show when={sheetError()}>{(message) => <RowError message={message()} />}</Show>
                  </section>
                </div>
              </>
            )}
          </Show>
        </DrawerContent>
      </Drawer>
    </Page>
  )
}
