import { tenancyLabel, tenantLabel } from "../format.ts"
import type { AdminApi, AgentRow, OverrideBody, SignInMode, TenantRow, TenantScope } from "../http.ts"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Icon } from "@loftbox/shared/ui/icon"
import { cls } from "@loftbox/shared/ui/cls"
import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox"
import { mutationQueue } from "../mutations.ts"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import { createSignal, createStore, For, reconcile, Show, untrack } from "solid-js"

const modes: readonly { readonly value: SignInMode; readonly label: string }[] = [
  { value: "gateway", label: "gateway" },
  { value: "user", label: "user" },
]

const scopes: readonly Choice[] = [
  { value: "all", label: "All tenants" },
  { value: "none", label: "No tenants" },
  { value: "selected", label: "Selected tenants" },
]

const accessChoices: readonly Choice[] = [
  { value: "inherit", label: "Inherit access" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
]

const signInChoices: readonly Choice[] = [{ value: "inherit", label: "Inherit sign-in" }, ...modes]

type ScopeChoice = "all" | "none" | "selected"
type AccessChoice = "inherit" | "enabled" | "disabled"
type SignInChoice = "inherit" | SignInMode

function scopeChoiceOf(scope: TenantScope): ScopeChoice {
  return typeof scope === "string" ? scope : "selected"
}

function signInMeaning(mode: SignInMode): string {
  return mode === "gateway" ? "Uses the organization's gateway and budget." : "Uses each person's provider account, outside gateway metering."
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
  const enqueue = mutationQueue()
  const [view, setView] = createStore<{ defaultAgent: string; agents: AgentRow[] }>({ defaultAgent: "", agents: [] })
  const [loaded, setLoaded] = createSignal(false)
  const [tenants, setTenants] = createSignal<readonly TenantRow[]>([])
  const [loadError, setLoadError] = createSignal(false)
  const [openName, setOpenName] = createSignal<string | null>(null)
  const [saving, setSaving] = createSignal<string | null>(null)
  const [rowError, setRowError] = createSignal<{ readonly name: string; readonly message: string } | null>(null)
  const [sheetPending, setSheetPending] = createSignal(false)
  const [sheetError, setSheetError] = createSignal<string | null>(null)
  const [addTarget, setAddTarget] = createSignal<string | null>(null)
  const [newAccess, setNewAccess] = createSignal<AccessChoice>("inherit")
  const [newSignIn, setNewSignIn] = createSignal<SignInChoice>("inherit")
  const [scopeChoice, setScopeChoice] = createSignal<ScopeChoice>("all")
  const [scopeDraft, setScopeDraft] = createSignal<readonly string[]>([])

  const load = async () => {
    try {
      const [agentsView, tenantList] = await Promise.all([api.agents(), api.tenants()])
      setView((current) => {
        current.defaultAgent = agentsView.defaultAgent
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

  const selected = () => view.agents.find((agent) => agent.name === openName()) ?? null

  const currentAgent = (name: string) => {
    const agent = view.agents.find((candidate) => candidate.name === name)
    if (!agent) throw new Error("agent unavailable")
    return agent
  }

  const close = () => {
    setOpenName(null)
    setSheetError(null)
    setAddTarget(null)
    setNewAccess("inherit")
    setNewSignIn("inherit")
  }

  const openAgent = (agent: AgentRow) => {
    setSheetError(null)
    setAddTarget(null)
    setNewAccess("inherit")
    setNewSignIn("inherit")
    setScopeChoice(scopeChoiceOf(agent.policy.tenants))
    setScopeDraft(typeof agent.policy.tenants === "string" ? [] : [...agent.policy.tenants])
    setOpenName(agent.name)
  }

  const saveSignIn = async (agent: AgentRow, signIn: SignInMode) => {
    if (saving() !== null || agent.policy.signIn === signIn) return
    setRowError(null)
    setSaving(agent.name)
    try {
      await enqueue(() => untrack(async () => {
        const current = currentAgent(agent.name)
        const saved = await api.saveAgent(agent.name, { tenants: current.policy.tenants, signIn })
        patchAgent(agent.name, (draft) => { draft.policy = saved.policy })
      }))
    } catch {
      setRowError({ name: agent.name, message: `Couldn't save sign-in for ${agent.label}.` })
    } finally {
      setSaving(null)
    }
  }

  const tenantName = (id: string) => {
    const tenant = tenants().find((row) => row.id === id)
    return tenant ? tenantLabel(tenant) : id
  }

  const scopeCandidates = () => [...new Set([...tenants().map((tenant) => tenant.id), ...scopeDraft()])]
  const scopeDirty = (agent: AgentRow) => {
    const old = agent.policy.tenants
    if (scopeChoice() !== scopeChoiceOf(old)) return true
    if (typeof old === "string") return false
    return old.length !== scopeDraft().length || old.some((tenant) => !scopeDraft().includes(tenant))
  }

  const saveScope = async (agent: AgentRow) => {
    if (sheetPending() || !scopeDirty(agent)) return
    const choice = scopeChoice()
    const scope: TenantScope = choice === "selected" ? [...scopeDraft()] : choice
    if (typeof scope !== "string" && scope.length === 0) return
    setSheetPending(true)
    setSheetError(null)
    try {
      await enqueue(() => untrack(async () => {
        const current = currentAgent(agent.name)
        const saved = await api.saveAgent(agent.name, { tenants: scope, signIn: current.policy.signIn })
        patchAgent(agent.name, (draft) => { draft.policy = saved.policy })
      }))
    } catch {
      setSheetError(`Couldn't save tenant access for ${agent.label}.`)
    } finally {
      setSheetPending(false)
    }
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
    const access = newAccess()
    const signIn = newSignIn()
    if (!tenant || sheetPending() || (access === "inherit" && signIn === "inherit")) return
    const body: OverrideBody = { enabled: access === "inherit" ? undefined : access === "enabled", signIn: signIn === "inherit" ? undefined : signIn }
    setSheetPending(true)
    setSheetError(null)
    try {
      await enqueue(() => untrack(async () => {
        const saved = await api.addOverride(agent.name, tenant, body)
        patchAgent(agent.name, (draft) => { reconcile(saved.overrides, "tenant")(draft.overrides) })
      }))
      setAddTarget(null)
      setNewAccess("inherit")
      setNewSignIn("inherit")
    } catch {
      setSheetError(`Couldn't add the override for ${tenantName(tenant)}.`)
    } finally {
      setSheetPending(false)
    }
  }

  const removeOverride = async (agent: AgentRow, tenant: string) => {
    if (sheetPending()) return
    setSheetPending(true)
    setSheetError(null)
    try {
      await enqueue(() => untrack(async () => {
        await api.removeOverride(agent.name, tenant)
        patchAgent(agent.name, (current) => { current.overrides = current.overrides.filter((override) => override.tenant !== tenant) })
      }))
    } catch {
      setSheetError(`Couldn't remove the override for ${tenantName(tenant)}.`)
    } finally {
      setSheetPending(false)
    }
  }

  const changeOverride = async (agent: AgentRow, tenant: string, change: OverrideBody) => {
    if (sheetPending()) return
    setSheetPending(true)
    setSheetError(null)
    try {
      await enqueue(() => untrack(async () => {
        const current = currentAgent(agent.name)
        const override = current.overrides.find((candidate) => candidate.tenant === tenant)
        if (!override) throw new Error("override unavailable")
        const next: OverrideBody = { enabled: override.enabled, signIn: override.signIn, ...change }
        if (next.enabled === undefined && next.signIn === undefined) {
          await api.removeOverride(agent.name, tenant)
          patchAgent(agent.name, (draft) => { draft.overrides = draft.overrides.filter((candidate) => candidate.tenant !== tenant) })
        } else {
          const saved = await api.addOverride(agent.name, tenant, next)
          patchAgent(agent.name, (draft) => { reconcile(saved.overrides, "tenant")(draft.overrides) })
        }
      }))
    } catch {
      setSheetError(`Couldn't save the override for ${tenantName(tenant)}.`)
    } finally {
      setSheetPending(false)
    }
  }

  const columns: readonly Column<AgentRow>[] = [
    { key: "agent", header: "Agent", cell: (agent) => (
      <span class="flex flex-col gap-0.5">
        <span>{agent.label}</span>
        <Show when={agent.name === view.defaultAgent}><span class="text-xs font-normal text-ink-muted">Configured default</span></Show>
      </span>
    ) },
    {
      key: "signIn",
      header: "Sign-in",
      cell: (agent) => (
        <div>
          <SignInControl
            agent={agent}
            disabled={saving() !== null}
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
      <p class="mb-4 text-sm text-ink-muted">Access and sign-in changes apply on the tenant's next workspace start. Gateway budgets do not cover agents using personal provider accounts.</p>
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
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-lg"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
                  <section aria-label={`Default tenant access for ${agent().label}`} class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Default tenant access</h3>
                    <ChoiceSelect
                      label={`Tenant access for ${agent().label}`}
                      items={scopes}
                      value={scopeChoice()}
                      disabled={sheetPending()}
                      onValueChange={(value) => {
                        if (value === "all" || value === "none" || value === "selected") setScopeChoice(value)
                      }}
                    />
                    <Show when={scopeChoice() === "selected"}>
                      <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                        <For each={scopeCandidates()}>
                          {(tenant) => (
                            <li class="flex items-center gap-2 bg-surface px-3 py-2 text-[13px] text-ink">
                              <Checkbox
                                aria-label={`Allow ${tenantName(tenant)} to use ${agent().label} by default`}
                                checked={scopeDraft().includes(tenant)}
                                disabled={sheetPending()}
                                onCheckedChange={(checked) => setScopeDraft((current) => checked === true ? [...new Set([...current, tenant])] : current.filter((id) => id !== tenant))}
                                class="grid size-4 shrink-0 place-items-center rounded border border-line-strong bg-surface text-accent-ink data-checked:border-accent data-checked:bg-accent-soft"
                              >
                                <CheckboxIndicator><Icon name="check" class="size-3" /></CheckboxIndicator>
                              </Checkbox>
                              {tenantName(tenant)}
                            </li>
                          )}
                        </For>
                      </ul>
                      <Show when={scopeDraft().length === 0}><p class="text-xs text-ink-muted">Select at least one tenant, or choose No tenants.</p></Show>
                    </Show>
                    <Button size="sm" variant="secondary" disabled={sheetPending() || !scopeDirty(agent()) || (scopeChoice() === "selected" && scopeDraft().length === 0)} onClick={() => void saveScope(agent())}>
                      Save tenant access
                    </Button>
                  </section>
                  <section aria-label={`Tenant overrides for ${agent().label}`} class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Overrides</h3>
                    <p class="text-xs text-ink-muted">Overrides take precedence over the default policy. Inheriting both values removes the override.</p>
                    <Show
                      when={agent().overrides.length > 0}
                      fallback={<p class="text-xs text-ink-subtle">Every tenant follows the default policy.</p>}
                    >
                      <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                        <For each={agent().overrides}>
                          {(override) => (
                            <li class="flex flex-wrap items-center gap-2 bg-surface px-3 py-2.5">
                              <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                {tenantName(override.tenant)}
                              </span>
                              <ChoiceSelect
                                label={`Access override for ${tenantName(override.tenant)}`}
                                items={accessChoices}
                                value={override.enabled === undefined ? "inherit" : override.enabled ? "enabled" : "disabled"}
                                disabled={sheetPending()}
                                onValueChange={(value) => {
                                  if (value === "inherit" || value === "enabled" || value === "disabled") void changeOverride(agent(), override.tenant, { enabled: value === "inherit" ? undefined : value === "enabled" })
                                }}
                              />
                              <ChoiceSelect
                                label={`Sign-in override for ${tenantName(override.tenant)}`}
                                items={signInChoices}
                                value={override.signIn ?? "inherit"}
                                disabled={sheetPending()}
                                onValueChange={(value) => {
                                  if (value === "inherit" || value === "gateway" || value === "user") void changeOverride(agent(), override.tenant, { signIn: value === "inherit" ? undefined : value })
                                }}
                              />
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
                      fallback={<p class="text-xs text-ink-subtle">{tenants().length === 0 ? "No tenants have signed in yet." : "Every tenant has an override."}</p>}
                    >
                      <div class="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3">
                        <div class="min-w-0 flex-1">
                          <div class="mb-1 text-xs text-ink-subtle">Add a tenant</div>
                          <ChoiceSelect
                            label={`Tenant to override for ${agent().label}`}
                            items={remainingItems()}
                            value={addTarget() ?? remaining()[0]?.id ?? ""}
                            onValueChange={setAddTarget}
                            disabled={sheetPending()}
                          />
                        </div>
                        <div class="flex flex-wrap items-center gap-2">
                          <ChoiceSelect label="Access for new override" items={accessChoices} value={newAccess()} disabled={sheetPending()} onValueChange={(value) => { if (value === "inherit" || value === "enabled" || value === "disabled") setNewAccess(value) }} />
                          <ChoiceSelect label="Sign-in for new override" items={signInChoices} value={newSignIn()} disabled={sheetPending()} onValueChange={(value) => { if (value === "inherit" || value === "gateway" || value === "user") setNewSignIn(value) }} />
                        </div>
                        <div>
                          <Button size="sm" variant="secondary" disabled={sheetPending() || (newAccess() === "inherit" && newSignIn() === "inherit")} onClick={() => void addOverride(agent())}>Add override</Button>
                        </div>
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
