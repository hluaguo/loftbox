import { Button } from "@loftbox/shared/ui/button"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, createStore, For, Show } from "solid-js"
import { InlineAmount } from "./edit.tsx"
import { rate } from "./format.ts"
import type { ModelPrice, PriceRates } from "./http.ts"
import { RowError } from "./page.tsx"

export const rateFields: readonly { field: keyof PriceRates; label: string }[] = [
  { field: "input", label: "Input" },
  { field: "output", label: "Output" },
  { field: "cacheRead", label: "Cache read" },
  { field: "cacheWrite", label: "Cache write" },
]

export function NewPrice(props: { onSave: (cost: ModelPrice) => Promise<void> }) {
  const [draft, setDraft] = createStore({ input: "", output: "", cacheRead: "", cacheWrite: "" })
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const valid = () => rateFields.every(({ field }) => draft[field].trim() !== "" && Number.isFinite(Number(draft[field])) && Number(draft[field]) >= 0)
  const save = async () => {
    if (!valid() || pending()) return
    setPending(true)
    setFailed(false)
    try {
      await props.onSave({ input: Number(draft.input), output: Number(draft.output), cacheRead: Number(draft.cacheRead), cacheWrite: Number(draft.cacheWrite) })
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <div class="flex flex-col gap-3">
      <p class="text-xs text-ink-muted">Enter all four USD rates per million tokens. Use zero only for rates that are free.</p>
      <For each={rateFields}>
        {({ field, label }) => (
          <label class="flex items-center justify-between gap-3 text-xs text-ink-muted">
            {label}
            <Input
              aria-label={`${label} rate`}
              inputmode="decimal"
              value={draft[field]}
              disabled={pending()}
              onValueChange={(value) => setDraft((current) => { current[field] = value })}
              class="h-7 w-32 rounded-lg border border-line-strong bg-surface px-2 text-end text-[13px] tabular-nums text-ink"
            />
          </label>
        )}
      </For>
      <Button size="sm" variant="primary" disabled={!valid() || pending()} onClick={() => void save()}>
        Save price
      </Button>
      <Show when={failed()}><RowError message="Couldn't save the price." /></Show>
    </div>
  )
}

export function PriceSchedule(props: {
  cost: ModelPrice
  onRate: (field: keyof PriceRates, value: number, threshold?: number) => Promise<void>
}) {
  const rates = (cost: PriceRates, label: string, threshold?: number) => (
    <div class="grid grid-cols-2 gap-2">
      <For each={rateFields}>
        {({ field, label: fieldLabel }) => (
          <div class="flex flex-col text-xs text-ink-subtle">
            {fieldLabel}
            <InlineAmount
              label={`${label} ${fieldLabel.toLowerCase()} rate`}
              value={cost[field]}
              format={rate}
              errorLabel="Couldn't save the rate."
              onSave={(value) => props.onRate(field, value, threshold)}
            />
          </div>
        )}
      </For>
    </div>
  )
  return (
    <div class="flex flex-col gap-3 text-xs text-ink-muted">
      <p>USD per million tokens</p>
      <div class="rounded-xl border border-line p-3">
        <h4 class="mb-2 font-medium text-ink">Base rates</h4>
        {rates(props.cost, "Base")}
      </div>
      <For each={props.cost.tiers ?? []}>
        {(tier) => {
          const label = () => `Above ${tier.inputTokensAbove.toLocaleString("en-US")} prompt tokens`
          return (
            <div class="rounded-xl border border-line p-3">
              <h4 class="mb-2 font-medium text-ink">{label()}</h4>
              {rates(tier, label(), tier.inputTokensAbove)}
            </div>
          )
        }}
      </For>
      <Show when={(props.cost.tiers?.length ?? 0) > 0}>
        <p>Tier thresholds count input, cache-read and cache-write tokens together.</p>
      </Show>
    </div>
  )
}
