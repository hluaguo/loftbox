import { Button } from "@loftbox/shared/ui/button"
import { Field, FieldLabel } from "@ui-sdk/solid/field"
import { Input } from "@ui-sdk/solid/input"
import { createSignal, createStore, For, Show } from "solid-js"
import { InlineAmount, InlineRemove } from "./edit.tsx"
import { rate } from "./format.ts"
import type { ModelPrice, PriceRates, PriceTier } from "./http.ts"
import { RowError } from "./page.tsx"

export const rateFields: readonly { field: keyof PriceRates; label: string }[] = [
  { field: "input", label: "Input" },
  { field: "output", label: "Output" },
  { field: "cacheRead", label: "Cache read" },
  { field: "cacheWrite", label: "Cache write" },
]

function tokenCount(value: number) {
  return value.toLocaleString("en-US")
}

function validRate(value: string) {
  return value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0
}

export function NewPrice(props: { onSave: (cost: ModelPrice) => Promise<void> }) {
  const [draft, setDraft] = createStore({ input: "", output: "", cacheRead: "", cacheWrite: "" })
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const valid = () => rateFields.every(({ field }) => validRate(draft[field]))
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

function NewTier(props: { tiers: readonly PriceTier[]; onSave: (tier: PriceTier) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = createStore({ threshold: "", input: "", output: "", cacheRead: "", cacheWrite: "" })
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const threshold = () => Number(draft.threshold)
  const validThreshold = () => draft.threshold.trim() !== "" && Number.isSafeInteger(threshold()) && threshold() >= 0 && !props.tiers.some((tier) => tier.inputTokensAbove === threshold())
  const valid = () => validThreshold() && rateFields.every(({ field }) => validRate(draft[field]))
  const save = async () => {
    if (!valid() || pending()) return
    setPending(true)
    setFailed(false)
    try {
      await props.onSave({ inputTokensAbove: threshold(), input: Number(draft.input), output: Number(draft.output), cacheRead: Number(draft.cacheRead), cacheWrite: Number(draft.cacheWrite) })
      props.onCancel()
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  const inputClass = "h-7 w-32 rounded-lg border border-line-strong bg-surface px-2 text-end text-[13px] tabular-nums text-ink"
  return (
    <div class="flex flex-col gap-3 rounded-xl border border-line p-3">
      <h4 class="font-medium text-ink">New tier</h4>
      <Field name="tier-threshold" class="flex items-center justify-between gap-3 text-xs text-ink-muted">
        <FieldLabel>Tier threshold</FieldLabel>
        <Input inputmode="numeric" value={draft.threshold} disabled={pending()} onValueChange={(value) => setDraft((current) => { current.threshold = value })} class={inputClass} />
      </Field>
      <Show when={draft.threshold !== "" && !validThreshold()}><RowError message="Enter a distinct, non-negative whole number of tokens." /></Show>
      <For each={rateFields}>
        {({ field, label }) => (
          <Field name={`tier-${field}`} class="flex items-center justify-between gap-3 text-xs text-ink-muted">
            <FieldLabel>Tier {label.toLowerCase()} rate</FieldLabel>
            <Input inputmode="decimal" value={draft[field]} disabled={pending()} onValueChange={(value) => setDraft((current) => { current[field] = value })} class={inputClass} />
          </Field>
        )}
      </For>
      <div class="flex items-center gap-2">
        <Button size="sm" variant="secondary" disabled={!valid() || pending()} onClick={() => void save()}>Save tier</Button>
        <Button size="sm" variant="ghost" disabled={pending()} onClick={props.onCancel}>Cancel</Button>
      </div>
      <Show when={failed()}><RowError message="Couldn't save the tier." /></Show>
    </div>
  )
}

function RateGrid(props: { cost: PriceRates; label: string; threshold?: number; onRate: (field: keyof PriceRates, value: number, threshold?: number) => Promise<void> }) {
  return (
    <div class="grid grid-cols-2 gap-2">
      <For each={rateFields}>
        {({ field, label }) => (
          <div class="flex flex-col text-xs text-ink-subtle">
            {label}
            <InlineAmount
              label={`${props.label} ${label.toLowerCase()} rate`}
              value={props.cost[field]}
              format={rate}
              errorLabel="Couldn't save the rate."
              onSave={(value) => props.onRate(field, value, props.threshold)}
            />
          </div>
        )}
      </For>
    </div>
  )
}

export function PriceSchedule(props: {
  cost: ModelPrice
  onRate: (field: keyof PriceRates, value: number, threshold?: number) => Promise<void>
  onThreshold: (previous: number, next: number) => Promise<void>
  onAdd: (tier: PriceTier) => Promise<void>
  onRemove: (threshold: number) => Promise<void>
}) {
  const [adding, setAdding] = createSignal(false)
  return (
    <div class="flex flex-col gap-3 text-xs text-ink-muted">
      <p>USD per million tokens</p>
      <div class="rounded-xl border border-line p-3">
        <h4 class="mb-2 font-medium text-ink">Base rates</h4>
        <RateGrid cost={props.cost} label="Base" onRate={props.onRate} />
      </div>
      <For each={(props.cost.tiers ?? []).map((tier) => tier.inputTokensAbove)}>
        {(threshold) => {
          const label = `Above ${tokenCount(threshold)} prompt tokens`
          const current = () => props.cost.tiers?.find((tier) => tier.inputTokensAbove === threshold)
          return (
            <Show when={current()}>
              {(tier) => (
                <div class="rounded-xl border border-line p-3">
                  <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h4 class="font-medium text-ink">{label}</h4>
                    <InlineRemove
                      label={`Remove tier above ${tokenCount(threshold)} prompt tokens`}
                      question={`Remove the tier above ${tokenCount(threshold)} prompt tokens?`}
                      errorLabel="Couldn't remove the tier."
                      onRemove={() => props.onRemove(threshold)}
                    />
                  </div>
                  <div class="mb-3 flex items-center gap-2 text-xs text-ink-subtle">
                    Threshold
                    <InlineAmount label={`Prompt token threshold above ${tokenCount(threshold)}`} value={threshold} integer format={tokenCount} errorLabel="Couldn't save the threshold. Use a distinct token count." onSave={(value) => props.onThreshold(threshold, value)} />
                  </div>
                  <RateGrid cost={tier()} label={label} threshold={threshold} onRate={props.onRate} />
                </div>
              )}
            </Show>
          )
        }}
      </For>
      <Show when={(props.cost.tiers?.length ?? 0) > 0}>
        <p>Tier thresholds count input, cache-read and cache-write tokens together.</p>
      </Show>
      <Show when={adding()} fallback={<div><Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Add tier</Button></div>}>
        <NewTier tiers={props.cost.tiers ?? []} onSave={props.onAdd} onCancel={() => setAdding(false)} />
      </Show>
    </div>
  )
}
