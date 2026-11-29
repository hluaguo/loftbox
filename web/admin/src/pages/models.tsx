import { InlineAmount, InlineRemove, InlineText } from "../edit.tsx"
import { budget, spend, tenantLabel, tokens } from "../format.ts"
import { gatewayHostedTools, hostedToolLabel } from "../hosted-tools.ts"
import type { AdminApi, GatewayDefaults, GatewayKey, GatewayModel, HostedToolPrices, ModelPrice, TenantRow } from "../http.ts"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { Icon } from "@loftbox/shared/ui/icon"
import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/solid/drawer"
import type { JSX } from "@solidjs/web"
import { createSignal, For, Show, untrack } from "solid-js"

const emptyPrice: ModelPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

function Fact(props: { label: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-0.5 bg-surface p-3">
      <div class="text-sm font-medium tabular-nums text-ink">{props.children}</div>
      <div class="text-xs text-ink-subtle">{props.label}</div>
    </div>
  )
}

function priceOf(model: GatewayModel, field: keyof ModelPrice): number | null {
  return model.cost ? model.cost[field] : null
}

function allows(key: GatewayKey, model: GatewayModel): boolean {
  return key.allowedModels.includes(model.id)
}

export function ModelsPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const [models, setModels] = createSignal<readonly GatewayModel[] | null>(null)
  const [defaults, setDefaults] = createSignal<GatewayDefaults | null>(null)
  const [prices, setPrices] = createSignal<HostedToolPrices>({})
  const [keys, setKeys] = createSignal<readonly GatewayKey[]>([])
  const [tenants, setTenants] = createSignal<readonly TenantRow[]>([])
  const [loadError, setLoadError] = createSignal(false)
  const [openId, setOpenId] = createSignal<string | null>(null)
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
    setSheetError(null)
  }

  const openModel = (model: GatewayModel) => {
    setSheetError(null)
    setOpenId(model.id)
  }

  const replaceModel = (saved: GatewayModel) => {
    setModels((current) => current?.map((model) => (model.id === saved.id ? saved : model)) ?? null)
  }

  const saveBudget = async (value: number) => {
    const current = defaults()
    if (!current) throw new Error("defaults unavailable")
    setDefaults(await api.saveGatewayDefaults({ ...current, budgetUsd: value }))
  }

  const saveTool = async (tool: string, value: number) => {
    const saved = await api.saveHostedTool(tool, value)
    setPrices((current) => ({ ...current, [saved.tool]: saved.priceUsd }))
  }

  const savePrice = async (model: GatewayModel, field: keyof ModelPrice, value: number) => {
    const saved = await api.saveModel({ ...model, cost: { ...(model.cost ?? emptyPrice), [field]: value } })
    replaceModel(saved)
  }

  const saveLabel = async (model: GatewayModel, field: { name?: string; description?: string }) => {
    const saved = await api.saveModel({ ...model, ...field })
    replaceModel(saved)
  }

  const removePrice = async (model: GatewayModel) => {
    await api.deletePrice(model.id)
    setModels(await api.gatewayModels())
  }

  const removeTool = async (tool: string) => {
    await api.deleteHostedTool(tool)
    setPrices(await api.hostedTools())
  }

  const replaceKey = (saved: GatewayKey) => {
    setKeys((current) => current.map((key) => (key.tenant === saved.tenant ? saved : key)))
  }

  const toggleEntitlement = async (key: GatewayKey, model: GatewayModel, allowed: boolean) => {
    setSheetError(null)
    const next = allowed ? [...key.allowedModels, model.id] : key.allowedModels.filter((id) => id !== model.id)
    try {
      replaceKey(await api.patchKey(key.tenant, { allowedModels: next }))
    } catch {
      setSheetError({ tenant: key.tenant, message: `Couldn't change the models for ${tenantName(key.tenant)}.` })
    }
  }

  const saveKeyBudget = async (key: GatewayKey, value: number) => {
    setSheetError(null)
    replaceKey(await api.patchKey(key.tenant, { budgetUsd: value }))
  }

  const saveKeyHourly = async (key: GatewayKey, value: number) => {
    setSheetError(null)
    replaceKey(await api.patchKey(key.tenant, { hourlyLimitUsd: value }))
  }

  const saveKeyRpm = async (key: GatewayKey, value: number) => {
    setSheetError(null)
    replaceKey(await api.patchKey(key.tenant, { rpm: value }))
  }

  const columns: readonly Column<GatewayModel>[] = [
    { key: "model", header: "Model", cell: (model) => model.id },
    {
      key: "name",
      header: "Name",
      cell: (model) => (
        <InlineText
          label={`Name for ${model.id}`}
          value={model.name ?? ""}
          placeholder="Uses the id"
          maxLength={60}
          errorLabel="Couldn't save the name."
          onSave={(value) => saveLabel(model, { name: value })}
        />
      ),
    },
    {
      key: "description",
      header: "Description",
      cell: (model) => (
        <InlineText
          label={`Description for ${model.id}`}
          value={model.description ?? ""}
          placeholder="No description"
          maxLength={200}
          errorLabel="Couldn't save the description."
          onSave={(value) => saveLabel(model, { description: value })}
        />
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
        <InlineAmount
          label={`Input price for ${model.id}`}
          value={priceOf(model, "input")}
          unset="No price"
          format={budget}
          errorLabel="Couldn't save the price."
          align="end"
          onSave={(value) => savePrice(model, "input", value)}
        />
      ),
    },
    {
      key: "output",
      header: "Output /M",
      align: "end",
      cell: (model) => (
        <InlineAmount
          label={`Output price for ${model.id}`}
          value={priceOf(model, "output")}
          unset="No price"
          format={budget}
          errorLabel="Couldn't save the price."
          align="end"
          onSave={(value) => savePrice(model, "output", value)}
        />
      ),
    },
    {
      key: "remove",
      header: "",
      align: "end",
      cell: (model) => (
        <Show when={model.cost !== undefined}>
          <InlineRemove
            label={`Remove the price for ${model.id}`}
            question={`Remove the price for ${model.id}?`}
            errorLabel={`Couldn't remove the price for ${model.id}.`}
            onRemove={() => removePrice(model)}
          />
        </Show>
      ),
    },
  ]

  return (
    <Page title="Models & budgets">
      <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load models and budgets." onRetry={() => void load()} />}>
        <Show when={models() && defaults()} fallback={<TableSkeleton label="Loading models…" columns={8} />}>
          <section
            aria-label="Defaults"
            class="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3"
          >
            <Fact label="Default budget">
              <InlineAmount
                label="Default budget"
                value={defaults()?.budgetUsd ?? null}
                format={budget}
                errorLabel="Couldn't save the default budget."
                size="sm"
                onSave={saveBudget}
              />
            </Fact>
            <For each={tools()}>
              {(tool) => (
                <Fact label={hostedToolLabel(tool)}>
                  <div class="flex flex-wrap items-center gap-2">
                    <InlineAmount
                      label={`Price of ${hostedToolLabel(tool)}`}
                      value={prices()[tool] ?? null}
                      unset="No price"
                      format={budget}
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
                  </div>
                </Fact>
              )}
            </For>
          </section>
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
        side="end"
        open={selected() !== null}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DrawerBackdrop class="bg-scrim" />
        <DrawerContent class="flex h-full w-[min(92vw,28rem)] flex-col bg-raised shadow-pop">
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
                    class="ui-button-frame ui-btn-ghost inline-flex size-8 shrink-0 items-center justify-center rounded-full"
                  >
                    <Icon name="close" />
                  </DrawerClose>
                </div>
                <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
                  <section aria-label={`Tenants entitled to ${model().id}`} class="flex flex-col gap-3">
                    <h3 class="text-sm font-medium text-ink">Tenants</h3>
                    <Show
                      when={keys().length > 0}
                      fallback={<p class="text-xs text-ink-subtle">No tenant has a key yet.</p>}
                    >
                      <ul class="flex flex-col gap-px overflow-hidden rounded-xl border border-line bg-line">
                        <For each={keys()}>
                          {(key) => (
                            <li class="flex flex-col gap-2 bg-surface px-3 py-2.5">
                              <div class="flex items-center gap-2">
                                <Checkbox
                                  aria-label={`${tenantName(key.tenant)} may use ${model().id}`}
                                  checked={allows(key, model())}
                                  onCheckedChange={(checked) => void toggleEntitlement(key, model(), checked === true)}
                                  class="grid size-4 shrink-0 place-items-center rounded border border-line-strong bg-surface text-accent-ink data-checked:border-accent data-checked:bg-accent-soft"
                                >
                                  <CheckboxIndicator>
                                    <Icon name="check" class="size-3" />
                                  </CheckboxIndicator>
                                </Checkbox>
                                <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                  {tenantName(key.tenant)}
                                </span>
                                <span class="text-xs tabular-nums text-ink-subtle">{spend(key.spentUsd)}</span>
                              </div>
                              <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 ps-6 text-xs text-ink-subtle">
                                <span class="inline-flex items-baseline gap-1">
                                  <InlineAmount
                                    label={`Budget for ${tenantName(key.tenant)}`}
                                    value={key.budgetUsd}
                                    format={budget}
                                    errorLabel={`Couldn't save the budget for ${tenantName(key.tenant)}.`}
                                    onSave={(value) => saveKeyBudget(key, value)}
                                  />
                                  budget
                                </span>
                                <span class="inline-flex items-baseline gap-1">
                                  <InlineAmount
                                    label={`Hourly limit for ${tenantName(key.tenant)}`}
                                    value={key.hourlyLimitUsd}
                                    format={budget}
                                    errorLabel={`Couldn't save the hourly limit for ${tenantName(key.tenant)}.`}
                                    onSave={(value) => saveKeyHourly(key, value)}
                                  />
                                  hourly
                                </span>
                                <span class="inline-flex items-baseline gap-1">
                                  <InlineAmount
                                    label={`Requests per minute for ${tenantName(key.tenant)}`}
                                    value={key.rpm}
                                    min={1}
                                    format={(value) => String(value)}
                                    errorLabel={`Couldn't save the requests per minute for ${tenantName(key.tenant)}.`}
                                    onSave={(value) => saveKeyRpm(key, value)}
                                  />
                                  rpm
                                </span>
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
        </DrawerContent>
      </Drawer>
    </Page>
  )
}
