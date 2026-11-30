import { InlineAmount, InlineRemove, InlineText } from "../edit.tsx"
import { BudgetDefaults, TenantBudgets } from "../budgets.tsx"
import { rate, spend, tenantLabel, tokens } from "../format.ts"
import { gatewayHostedTools, hostedToolLabel } from "../hosted-tools.ts"
import type { AdminApi, GatewayDefaults, GatewayKey, GatewayModel, HostedToolPrices, KeyPatch, ModelPrice, PriceRates, PriceTier, TenantRow } from "../http.ts"
import { NewPrice, PriceSchedule } from "../model-rates.tsx"
import { mutationQueue } from "../mutations.ts"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Icon } from "@loftbox/shared/ui/icon"
import { Button } from "@loftbox/shared/ui/button"
import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "../page.tsx"
import { createSignal, createStore, For, reconcile, Show, untrack } from "solid-js"

function changedList(values: readonly string[], value: string, enabled: boolean): string[] {
  return enabled ? [...new Set([...values, value])] : values.filter((candidate) => candidate !== value)
}

function EntitlementToggle(props: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => Promise<void> }) {
  const [pending, setPending] = createSignal(false)
  const change = async (checked: boolean) => {
    if (pending()) return
    setPending(true)
    try {
      await props.onChange(checked)
    } finally {
      setPending(false)
    }
  }
  return (
    <Checkbox
      aria-label={props.label}
      checked={props.checked}
      disabled={props.disabled || pending()}
      onCheckedChange={(checked) => void change(checked === true)}
      class="grid size-4 shrink-0 place-items-center rounded border border-line-strong bg-surface text-accent-ink data-checked:border-accent data-checked:bg-accent-soft data-disabled:opacity-50"
    >
      <CheckboxIndicator><Icon name="check" class="size-3" /></CheckboxIndicator>
    </Checkbox>
  )
}

export function ModelsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const enqueue = mutationQueue()
  const [records, setRecords] = createStore<{ models: GatewayModel[] | null; keys: GatewayKey[] }>({ models: null, keys: [] })
  const models = () => records.models
  const keys = () => records.keys
  const setModels = (value: GatewayModel[]) => setRecords((current) => {
    if (current.models) reconcile(value, "id")(current.models)
    else current.models = value
  })
  const setKeys = (value: GatewayKey[]) => setRecords((current) => { reconcile(value, "tenant")(current.keys) })
  const [defaults, setDefaults] = createSignal<GatewayDefaults | null>(null)
  const [prices, setPrices] = createSignal<HostedToolPrices>({})
  const [tenants, setTenants] = createSignal<readonly TenantRow[]>([])
  const [loadError, setLoadError] = createSignal(false)
  const [keyRefreshError, setKeyRefreshError] = createSignal(false)
  const [openId, setOpenId] = createSignal<string | null>(null)
  const [openTool, setOpenTool] = createSignal<string | null>(null)
  const [defaultError, setDefaultError] = createSignal<string | null>(null)
  const [sheetError, setSheetError] = createSignal<{ readonly tenant: string; readonly message: string } | null>(null)

  const load = async () => {
    try {
      const [modelList, defaultsView, toolPrices, keyList, tenantList] = await Promise.all([
        api.gatewayModels(),
        api.gatewayDefaults(),
        api.hostedTools(),
        api.keys(),
        api.tenants(),
      ])
      setModels(modelList)
      setDefaults(defaultsView)
      setPrices(toolPrices)
      setKeys(keyList)
      setTenants(tenantList)
      setLoadError(false)
      setKeyRefreshError(false)
    } catch {
      setLoadError(true)
    }
  }
  void load()

  const tools = (): readonly string[] => {
    const known = gatewayHostedTools.map((entry) => entry.tool)
    const listed = Object.keys(prices()).filter((tool) => !known.includes(tool))
    return [...known, ...listed]
  }

  const tenantName = (id: string) => {
    const tenant = tenants().find((row) => row.id === id)
    return tenant ? tenantLabel(tenant) : id
  }

  const selected = () => models()?.find((model) => model.id === openId()) ?? null

  const close = () => {
    setOpenId(null)
    setOpenTool(null)
    setSheetError(null)
    setDefaultError(null)
  }

  const openModel = (model: GatewayModel) => {
    close()
    setOpenId(model.id)
  }

  const replaceModel = (saved: GatewayModel) => {
    setRecords((current) => {
      const model = current.models?.find((candidate) => candidate.id === saved.id)
      if (model) reconcile(saved)(model)
    })
  }

  const currentModel = (id: string) => {
    const model = models()?.find((candidate) => candidate.id === id)
    if (!model) throw new Error("model unavailable")
    return model
  }

  const pricedTools = (candidates: readonly string[]) => candidates.filter((tool) => prices()[tool] !== undefined)
  const pricedModels = (ids: readonly string[]) => ids.filter((id) => models()?.some((model) => model.id === id && model.cost))

  const saveDefaults = (change: (current: GatewayDefaults) => GatewayDefaults) => enqueue(() => untrack(async () => {
    const current = defaults()
    if (!current) throw new Error("defaults unavailable")
    const next = change(current)
    next.models = pricedModels(next.models)
    if (next.allowedHostedTools) next.allowedHostedTools = pricedTools(next.allowedHostedTools)
    const saved = await api.saveGatewayDefaults(next)
    setDefaults(saved)
    if (saved.budgetReset !== current.budgetReset) {
      try {
        setKeys(await api.keys())
        setKeyRefreshError(false)
      } catch {
        setKeyRefreshError(true)
      }
    }
  }))

  const toggleDefault = async (kind: "models" | "allowedHostedTools", id: string, checked: boolean) => {
    setDefaultError(null)
    try {
      await saveDefaults((current) => {
        const filter = kind === "models" ? pricedModels : pricedTools
        if (checked && filter([id]).length === 0) throw new Error("price unavailable")
        return { ...current, [kind]: changedList(current[kind] ?? [], id, checked) }
      })
    } catch {
      setDefaultError("Couldn't change the default entitlement.")
    }
  }

  const saveTool = (tool: string, value: number) => enqueue(async () => {
    const saved = await api.saveHostedTool(tool, value)
    setDefaults(await api.gatewayDefaults())
    setPrices((current) => ({ ...current, [saved.tool]: saved.priceUsd }))
  })

  const savePrice = (id: string, field: keyof PriceRates, value: number, threshold?: number) => enqueue(() => untrack(async () => {
    const model = currentModel(id)
    if (!model.cost) throw new Error("model has no price")
    if (threshold !== undefined && !model.cost.tiers?.some((tier) => tier.inputTokensAbove === threshold)) throw new Error("price tier unavailable")
    const cost = threshold === undefined
      ? { ...model.cost, [field]: value }
      : { ...model.cost, tiers: model.cost.tiers?.map((tier) => tier.inputTokensAbove === threshold ? { ...tier, [field]: value } : tier) }
    replaceModel(await api.saveModel({ ...model, cost }))
  }))

  const changeTiers = (id: string, change: (tiers: readonly PriceTier[]) => PriceTier[]) => enqueue(() => untrack(async () => {
    const model = currentModel(id)
    if (!model.cost) throw new Error("model has no price")
    const tiers = change(model.cost.tiers ?? []).toSorted((a, b) => a.inputTokensAbove - b.inputTokensAbove)
    replaceModel(await api.saveModel({ ...model, cost: { ...model.cost, tiers } }))
  }))

  const saveThreshold = (id: string, previous: number, next: number) => changeTiers(id, (tiers) => {
    if (!Number.isSafeInteger(next) || next < 0 || !tiers.some((tier) => tier.inputTokensAbove === previous) || tiers.some((tier) => tier.inputTokensAbove === next)) throw new Error("invalid threshold")
    return tiers.map((tier) => tier.inputTokensAbove === previous ? { ...tier, inputTokensAbove: next } : tier)
  })

  const addTier = (id: string, tier: PriceTier) => changeTiers(id, (tiers) => {
    if (tiers.some((candidate) => candidate.inputTokensAbove === tier.inputTokensAbove)) throw new Error("duplicate threshold")
    return [...tiers, tier]
  })

  const removeTier = (id: string, threshold: number) => changeTiers(id, (tiers) => tiers.filter((tier) => tier.inputTokensAbove !== threshold))

  const setPrice = (id: string, cost: ModelPrice) => enqueue(() => untrack(async () => {
    const model = currentModel(id)
    if (model.cost) throw new Error("model already priced")
    replaceModel(await api.saveModel({ ...model, cost }))
  }))

  const saveLabel = (id: string, field: { name?: string; description?: string }) => enqueue(() => untrack(async () => {
    const model = currentModel(id)
    if (!model.cost) throw new Error("model has no price")
    replaceModel(await api.saveModel({ ...model, ...field }))
  }))

  const removePrice = (id: string) => enqueue(async () => {
    await api.deletePrice(id)
    const [modelList, nextDefaults, nextKeys] = await Promise.all([api.gatewayModels(), api.gatewayDefaults(), api.keys()])
    setDefaults(nextDefaults)
    setKeys(nextKeys)
    setModels(modelList)
  })

  const removeTool = (tool: string) => enqueue(async () => {
    await api.deleteHostedTool(tool)
    const [toolPrices, nextDefaults, nextKeys] = await Promise.all([api.hostedTools(), api.gatewayDefaults(), api.keys()])
    setDefaults(nextDefaults)
    setKeys(nextKeys)
    setPrices(toolPrices)
  })

  const replaceKey = (saved: GatewayKey) => {
    setRecords((current) => {
      const key = current.keys.find((candidate) => candidate.tenant === saved.tenant)
      if (key) reconcile(saved)(key)
    })
  }

  const toggleEntitlement = async (tenant: string, kind: "allowedModels" | "allowedHostedTools", id: string, allowed: boolean) => {
    setSheetError(null)
    try {
      await enqueue(() => untrack(async () => {
        const key = keys().find((candidate) => candidate.tenant === tenant)
        if (!key) throw new Error("key unavailable")
        const filter = kind === "allowedModels" ? pricedModels : pricedTools
        if (allowed && filter([id]).length === 0) throw new Error("price unavailable")
        const next = changedList(filter(key[kind] ?? []), id, allowed)
        replaceKey(await api.patchKey(tenant, { [kind]: next }))
      }))
    } catch {
      const subject = kind === "allowedModels" ? "models" : "hosted tools"
      setSheetError({ tenant, message: `Couldn't change the ${subject} for ${tenantName(tenant)}.` })
    }
  }

  const saveKey = (tenant: string, patch: KeyPatch) => enqueue(async () => {
    setSheetError(null)
    replaceKey(await api.patchKey(tenant, patch))
  })

  const columns: readonly Column<GatewayModel>[] = [
    { key: "model", header: "Model", cell: (model) => model.id },
    {
      key: "name",
      header: "Name",
      cell: (model) => (
        <Show when={model.cost} fallback={<span class="text-ink-muted">{model.name ?? "Uses the id"}</span>}>
          <InlineText
            label={`Name for ${model.id}`}
            value={model.name ?? ""}
            placeholder="Uses the id"
            maxLength={60}
            errorLabel="Couldn't save the name."
            onSave={(value) => saveLabel(model.id, { name: value })}
          />
        </Show>
      ),
    },
    {
      key: "description",
      header: "Description",
      cell: (model) => (
        <Show when={model.cost} fallback={<span class="text-ink-muted">{model.description ?? "No description"}</span>}>
          <InlineText
            label={`Description for ${model.id}`}
            value={model.description ?? ""}
            placeholder="No description"
            maxLength={200}
            errorLabel="Couldn't save the description."
            onSave={(value) => saveLabel(model.id, { description: value })}
          />
        </Show>
      ),
    },
    { key: "provider", header: "Provider", cell: (model) => <span class="text-ink-muted">{model.provider}</span> },
    {
      key: "context",
      header: "Context",
      align: "end",
      cell: (model) => <span class="text-ink-muted">{tokens(model.contextWindow)}</span>,
    },
    {
      key: "input",
      header: "Input /M",
      align: "end",
      cell: (model) => (
        <Show when={model.cost} fallback={<Button size="xs" variant="ghost" aria-label={`Set price for ${model.id}`} onClick={() => openModel(model)}>Set price</Button>}>
          {(cost) => <InlineAmount
            label={`Input price for ${model.id}`}
            value={cost().input}
            format={rate}
            errorLabel="Couldn't save the price."
            align="end"
            onSave={(value) => savePrice(model.id, "input", value)}
          />}
        </Show>
      ),
    },
    {
      key: "output",
      header: "Output /M",
      align: "end",
      cell: (model) => (
        <Show when={model.cost} fallback={<span class="text-ink-subtle">No price</span>}>
          {(cost) => <InlineAmount
            label={`Output price for ${model.id}`}
            value={cost().output}
            format={rate}
            errorLabel="Couldn't save the price."
            align="end"
            onSave={(value) => savePrice(model.id, "output", value)}
          />}
        </Show>
      ),
    },
    {
      key: "remove",
      header: "",
      align: "end",
      cell: (model) => (
        <Show when={model.cost}>
          <InlineRemove
            label={`Remove the price for ${model.id}`}
            question={`Remove the price for ${model.id}?`}
            errorLabel={`Couldn't remove the price for ${model.id}.`}
            onRemove={() => removePrice(model.id)}
          />
        </Show>
      ),
    },
  ]

  return (
    <Page title="Models & budgets">
      <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load models and budgets." onRetry={() => void load()} />}>
        <Show when={models() && defaults()} fallback={<TableSkeleton label="Loading models…" columns={8} />}>
          <p class="mb-6 text-sm text-ink-muted">These limits and prices apply to gateway traffic, not agents using their own provider accounts. Model access is enforced by the gateway; the workspace's model picker updates on its next start.</p>
          <nav aria-label="Models and budgets sections" class="sticky top-0 z-10 mb-6 flex flex-wrap gap-2 border-b border-line bg-surface py-2 text-[13px] font-medium text-ink-muted">
            <a class="rounded-lg px-3 py-2 hover:bg-hover hover:text-ink" href="#models">Models</a>
            <a class="rounded-lg px-3 py-2 hover:bg-hover hover:text-ink" href="#tenant-budgets">Tenant budgets</a>
            <a class="rounded-lg px-3 py-2 hover:bg-hover hover:text-ink" href="#defaults">Defaults & hosted tools</a>
          </nav>
          <section id="defaults" aria-label="Defaults" class="mb-6 flex scroll-mt-16 flex-col gap-3">
            <h2 class="text-base font-semibold text-ink">Defaults</h2>
            <Show when={defaults()}>{(value) => <BudgetDefaults value={value()} onSave={(patch) => saveDefaults((current) => ({ ...current, ...patch }))} />}</Show>
            <h3 class="text-sm font-medium text-ink">Hosted tools</h3>
            <p class="text-xs text-ink-muted">USD per call. A tool must have a price before it can be allowed.</p>
            <div class="divide-y divide-line rounded-xl border border-line">
            <For each={tools()}>
              {(tool) => (
                <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span class="text-[13px] font-medium text-ink">{hostedToolLabel(tool)}</span>
                  <div class="flex flex-wrap items-center gap-2">
                    <InlineAmount
                      label={`Price of ${hostedToolLabel(tool)}`}
                      value={prices()[tool] ?? null}
                      unset="No price"
                      format={rate}
                      errorLabel={`Couldn't save the price of ${hostedToolLabel(tool)}.`}
                      size="sm"
                      onSave={(value) => saveTool(tool, value)}
                    />
                    <Show when={prices()[tool] !== undefined}>
                      <InlineRemove
                        label={`Remove the price for ${hostedToolLabel(tool)}`}
                        question={`Remove the price for ${hostedToolLabel(tool)}?`}
                        errorLabel={`Couldn't remove the price for ${hostedToolLabel(tool)}.`}
                        onRemove={() => removeTool(tool)}
                      />
                    </Show>
                    <Button size="xs" variant="ghost" aria-label={`Manage ${hostedToolLabel(tool)} permissions`} onClick={() => { close(); setOpenTool(tool) }}>
                      Permissions
                    </Button>
                  </div>
                </div>
              )}
            </For>
            </div>
          </section>
          <TenantBudgets keys={keys()} tenantName={tenantName} onSave={saveKey} refreshError={keyRefreshError()} />
          <h2 id="models" class="mb-3 scroll-mt-16 text-base font-semibold text-ink">Models</h2>
          <Show
            when={(models() ?? []).length > 0}
            fallback={<Empty icon="layers" message="No model has a price yet." />}
          >
            <DataTable
              label="Models"
              columns={columns}
              rows={models() ?? []}
              rowKey={(model) => model.id}
              openLabel={(model) => `Open ${model.id}`}
              onOpen={openModel}
              openOnRowPress
            />
          </Show>
        </Show>
      </Show>

      <Drawer
        open={selected() !== null || openTool() !== null}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DrawerBackdrop />
        <DrawerContent class="w-[min(92vw,28rem)]">
          <Show when={selected()}>
            {(model) => (
              <>
                <div class="flex items-start gap-3 border-b border-line px-5 py-4">
                  <div class="min-w-0 flex-1">
                    <DrawerTitle class="truncate text-base font-semibold text-ink">{model().name ?? model().id}</DrawerTitle>
                    <div class="truncate text-xs text-ink-subtle">
                      {model().name ? `${model().id} · ` : ""}
                      {model().provider} · {tokens(model().contextWindow)} context
                    </div>
                  </div>
                  <DrawerClose
                    aria-label={`Close ${model().id}`}
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-lg"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
                  <section aria-label="Pricing" class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Pricing</h3>
                    <Show when={model().cost} fallback={<NewPrice onSave={(cost) => setPrice(model().id, cost)} />}>
                      {(cost) => <PriceSchedule
                        cost={cost()}
                        onRate={(field, value, threshold) => savePrice(model().id, field, value, threshold)}
                        onThreshold={(previous, next) => saveThreshold(model().id, previous, next)}
                        onAdd={(tier) => addTier(model().id, tier)}
                        onRemove={(threshold) => removeTier(model().id, threshold)}
                      />}
                    </Show>
                  </section>
                  <section aria-label={`Tenants entitled to ${model().id}`} class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Tenants</h3>
                    <div class="flex items-center gap-2 text-xs text-ink-muted">
                      <EntitlementToggle
                        label={`Allow ${model().id} by default`}
                        checked={!!model().cost && (defaults()?.models?.includes(model().id) ?? false)}
                        disabled={!model().cost}
                        onChange={(checked) => toggleDefault("models", model().id, checked)}
                      />
                      Allow by default for new tenants
                    </div>
                    <Show when={!model().cost}><p class="text-xs text-ink-subtle">Set a complete price before allowing this model.</p></Show>
                    <Show when={defaultError()}>{(message) => <RowError message={message()} />}</Show>
                    <Show
                      when={keys().length > 0}
                      fallback={<p class="text-xs text-ink-subtle">No tenant has a key yet.</p>}
                    >
                      <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                        <For each={keys()}>
                          {(key) => (
                            <li class="flex flex-col gap-2 bg-surface px-3 py-2.5">
                              <div class="flex items-center gap-2">
                                <EntitlementToggle
                                  label={`${tenantName(key.tenant)} may use ${model().id}`}
                                  checked={!!model().cost && (key.allowedModels?.includes(model().id) ?? false)}
                                  disabled={!model().cost}
                                  onChange={(checked) => toggleEntitlement(key.tenant, "allowedModels", model().id, checked)}
                                />
                                <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                  {tenantName(key.tenant)}
                                </span>
                                <span class="text-xs tabular-nums text-ink-subtle">{spend(key.spentUsd)}</span>
                              </div>
                              <Show when={sheetError()}>
                                {(error) => (
                                  <Show when={error().tenant === key.tenant}>
                                    <RowError message={error().message} />
                                  </Show>
                                )}
                              </Show>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                  </section>
                </div>
              </>
            )}
          </Show>
          <Show when={openTool()}>
            {(tool) => (
              <>
                <div class="flex items-start gap-3 border-b border-line px-5 py-4">
                  <div class="min-w-0 flex-1">
                    <DrawerTitle class="text-base font-semibold text-ink">{hostedToolLabel(tool())}</DrawerTitle>
                    <div class="text-xs text-ink-subtle">Hosted tool permissions</div>
                  </div>
                  <DrawerClose aria-label={`Close ${hostedToolLabel(tool())}`} class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-lg">
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <section aria-label={`${hostedToolLabel(tool())} permissions`} class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
                  <Show when={prices()[tool()] === undefined}><p class="text-xs text-ink-subtle">Set a price before allowing this hosted tool.</p></Show>
                  <div class="flex items-center gap-2 text-xs text-ink-muted">
                    <EntitlementToggle
                      label={`Allow ${hostedToolLabel(tool())} by default`}
                      checked={prices()[tool()] !== undefined && (defaults()?.allowedHostedTools?.includes(tool()) ?? false)}
                      disabled={prices()[tool()] === undefined}
                      onChange={(checked) => toggleDefault("allowedHostedTools", tool(), checked)}
                    />
                    Allow by default for new tenants
                  </div>
                  <Show when={defaultError()}>{(message) => <RowError message={message()} />}</Show>
                  <Show when={keys().length > 0} fallback={<p class="text-xs text-ink-subtle">No tenant has a key yet.</p>}>
                    <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                    <For each={keys()}>
                      {(key) => (
                        <li class="flex flex-col gap-2 bg-surface px-3 py-2.5">
                          <div class="flex items-center gap-2 text-[13px] font-medium text-ink">
                            <EntitlementToggle
                              label={`${tenantName(key.tenant)} may use ${hostedToolLabel(tool())}`}
                              checked={prices()[tool()] !== undefined && (key.allowedHostedTools?.includes(tool()) ?? false)}
                              disabled={prices()[tool()] === undefined}
                              onChange={(checked) => toggleEntitlement(key.tenant, "allowedHostedTools", tool(), checked)}
                            />
                            {tenantName(key.tenant)}
                          </div>
                          <Show when={sheetError()?.tenant === key.tenant}><RowError message={sheetError()?.message ?? ""} /></Show>
                        </li>
                      )}
                    </For>
                    </ul>
                  </Show>
                </section>
              </>
            )}
          </Show>
        </DrawerContent>
      </Drawer>
    </Page>
  )
}
