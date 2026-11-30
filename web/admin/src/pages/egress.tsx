import type { AdminApi, AgentRow, EgressPolicy, EgressRule } from "../http.ts"
import { Empty, LoadFailure, Page, RowError } from "../page.tsx"
import { DataTable, TableSkeleton, type Column } from "../table.tsx"
import { mutationQueue } from "../mutations.ts"
import { Button } from "@loftbox/shared/ui/button"
import { ChoiceSelect, type Choice } from "@loftbox/shared/ui/select"
import { Segmented, type Segment } from "@loftbox/shared/ui/segmented"
import { Input } from "@ui-sdk/solid/input"
import { createMemo, createSignal, For, Show, untrack } from "solid-js"

const modes: readonly Segment[] = [
  { value: "denylist", label: "denylist" },
  { value: "allowlist", label: "allowlist" },
]

const actions: readonly Choice[] = [
  { value: "allow", label: "allow" },
  { value: "deny", label: "deny" },
]

function ruleKey(rule: EgressRule): string {
  return JSON.stringify([rule.host, rule.agent ?? "", rule.action])
}

type RuleRow = EgressRule & { readonly key: string; readonly index: number }

function ruleRows(rules: readonly EgressRule[]): RuleRow[] {
  const occurrences = new Map<string, number>()
  return rules.map((rule, index) => {
    const key = ruleKey(rule)
    const occurrence = (occurrences.get(key) ?? 0) + 1
    occurrences.set(key, occurrence)
    return { ...rule, key: `${key}:${occurrence}`, index }
  })
}

export function EgressPage(props: { api: AdminApi }) {
  const api = untrack(() => props.api)
  const enqueue = mutationQueue()
  const [policy, setPolicy] = createSignal<EgressPolicy | null>(null)
  const [agents, setAgents] = createSignal<readonly AgentRow[]>([])
  const [loadError, setLoadError] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [savingMode, setSavingMode] = createSignal(false)
  const [drafting, setDrafting] = createSignal(false)
  const [editing, setEditing] = createSignal<string | null>(null)
  const [host, setHost] = createSignal("")
  const [action, setAction] = createSignal<"allow" | "deny">("allow")
  const [agent, setAgent] = createSignal("")
  const [pendingRule, setPendingRule] = createSignal(false)
  const [confirming, setConfirming] = createSignal<string | null>(null)
  const [removing, setRemoving] = createSignal<string | null>(null)
  const rows = createMemo(() => ruleRows(policy()?.rules ?? []))

  const load = async () => {
    try {
      const [view, agentsView] = await Promise.all([api.egress(), api.agents()])
      setPolicy(view)
      setAgents(agentsView.agents)
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }
  void load()

  const meaning = () =>
    policy()?.mode === "allowlist"
      ? "Unmatched public hosts are denied."
      : "Unmatched public hosts are allowed."

  const agentLabel = (name: string) => agents().find((row) => row.name === name)?.label ?? name

  const agentItems = (): readonly Choice[] => {
    const items = [
      { value: "", label: "Every agent" },
      { value: "guest", label: "Guest" },
      { value: "terminal", label: "Terminal" },
      ...agents().map((row) => ({ value: row.name, label: row.label })),
    ]
    if (!items.some((item) => item.value === agent())) items.push({ value: agent(), label: agent() })
    return items
  }

  const beginDraft = () => {
    setError(null)
    setConfirming(null)
    setEditing(null)
    setHost("")
    setAction("allow")
    setAgent("")
    setDrafting(true)
  }

  const beginEdit = (rule: RuleRow) => {
    setError(null)
    setConfirming(null)
    setEditing(rule.key)
    setHost(rule.host)
    setAction(rule.action)
    setAgent(rule.agent ?? "")
    setDrafting(true)
  }

  const cancelDraft = () => {
    setDrafting(false)
    setEditing(null)
    setHost("")
  }

  const saveMode = async (mode: string) => {
    if (savingMode() || (mode !== "denylist" && mode !== "allowlist")) return
    setSavingMode(true)
    setError(null)
    try {
      await enqueue(() => untrack(async () => {
        const current = policy()
        if (!current || current.mode === mode) return
        const saved = await api.saveEgress({ mode, rules: current.rules })
        setPolicy({ ...current, ...saved })
      }))
    } catch {
      setError("Couldn't save the egress mode.")
    } finally {
      setSavingMode(false)
    }
  }

  const saveRule = async () => {
    const value = host().trim().toLowerCase()
    if (!policy() || pendingRule() || value === "") return
    const rule: EgressRule = { host: value, action: action(), ...(agent() === "" ? {} : { agent: agent() }) }
    const editKey = editing()
    setPendingRule(true)
    setError(null)
    try {
      await enqueue(() => untrack(async () => {
        const current = policy()
        if (!current) return
        const target = rows().find((candidate) => candidate.key === editKey)
        if (editKey !== null && !target) throw new Error("rule unavailable")
        if (current.rules.some((candidate, index) => index !== target?.index && ruleKey(candidate) === ruleKey(rule))) {
          setError("That rule already exists.")
          return
        }
        const rules = target ? current.rules.map((candidate, index) => index === target.index ? rule : candidate) : [...current.rules, rule]
        const saved = await api.saveEgress({ mode: current.mode, rules })
        setPolicy({ ...current, ...saved })
        cancelDraft()
      }))
    } catch {
      setError(editKey === null ? "Couldn't add the rule." : "Couldn't save the rule.")
    } finally {
      setPendingRule(false)
    }
  }

  const removeRule = async (rule: RuleRow) => {
    if (!policy() || removing() !== null) return
    setRemoving(rule.key)
    setError(null)
    try {
      await enqueue(() => untrack(async () => {
        const current = policy()
        const target = rows().find((candidate) => candidate.key === rule.key)
        if (!current || !target) return
        const saved = await api.saveEgress({
          mode: current.mode,
          rules: current.rules.filter((_, index) => index !== target.index),
        })
        setPolicy({ ...current, ...saved })
      }))
      setConfirming(null)
    } catch {
      setError(`Couldn't remove ${rule.host}.`)
    } finally {
      setRemoving(null)
    }
  }

  const columns: readonly Column<RuleRow>[] = [
    { key: "host", header: "Host", cell: (rule) => rule.host },
    { key: "action", header: "Action", cell: (rule) => <span class="text-ink-muted">{rule.action}</span> },
    {
      key: "agent",
      header: "Agent",
      cell: (rule) => <span class="text-ink-muted">{rule.agent ? agentLabel(rule.agent) : "Every agent"}</span>,
    },
    {
      key: "remove",
      header: "",
      align: "end",
      cell: (rule) => (
        <Show
          when={confirming() === rule.key}
          fallback={
          <span class="inline-flex items-center gap-1">
            <Button size="xs" variant="ghost" aria-label={`Edit ${rule.host}`} disabled={drafting() || removing() !== null} onClick={() => beginEdit(rule)}>Edit</Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Remove ${rule.host}`}
              disabled={drafting() || removing() !== null}
              onClick={() => {
                setError(null)
                setConfirming(rule.key)
              }}
            >
              Remove
            </Button>
          </span>
          }
        >
          <span class="inline-flex items-center justify-end gap-2">
            <span class="text-xs text-ink">Remove {rule.host}?</span>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(null)}>
              Keep
            </Button>
            <Button
              size="xs"
              variant="danger"
              disabled={removing() !== null}
              onClick={() => void removeRule(rule)}
            >
              Remove
            </Button>
          </span>
        </Show>
      ),
    },
  ]

  const draftRow = () => (
    <tr class="border-t border-line bg-surface">
      <td class="px-3 py-2">
        <Input
          aria-label={editing() === null ? "New rule host" : "Edit rule host"}
          placeholder="api.example.com"
          value={host()}
          disabled={pendingRule()}
          onValueChange={(value) => setHost(value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault()
              void saveRule()
            }
            if (event.key === "Escape" && !pendingRule()) {
              event.preventDefault()
              cancelDraft()
            }
          }}
          ref={(element) => element.focus()}
          class="h-7 w-full rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink"
        />
      </td>
      <td class="px-3 py-2">
        <ChoiceSelect
          label={editing() === null ? "New rule action" : "Edit rule action"}
          items={actions}
          value={action()}
          disabled={pendingRule()}
          onValueChange={(value) => {
            if (value === "allow" || value === "deny") setAction(value)
          }}
        />
      </td>
      <td class="px-3 py-2">
        <ChoiceSelect label={editing() === null ? "New rule agent" : "Edit rule agent"} items={agentItems()} value={agent()} disabled={pendingRule()} onValueChange={setAgent} />
      </td>
      <td class="px-3 py-2 text-right">
        <Button size="xs" variant="ghost" disabled={pendingRule()} onClick={cancelDraft}>
          Cancel
        </Button>
        <Button
          class="ms-2"
          size="xs"
          variant="secondary"
          disabled={pendingRule() || host().trim() === ""}
          onClick={() => void saveRule()}
        >
          {editing() === null ? "Add" : "Save rule"}
        </Button>
      </td>
    </tr>
  )

  return (
    <Page
      title="Egress"
      action={
        <Button size="sm" variant="secondary" disabled={!policy() || drafting() || removing() !== null} onClick={beginDraft}>
          Add rule
        </Button>
      }
    >
      <Show when={!loadError()} fallback={<LoadFailure message="Couldn't load egress." onRetry={() => void load()} />}>
        <Show when={policy()} fallback={<TableSkeleton label="Loading egress…" columns={4} />}>
          {(current) => (
            <>
              <div class="mb-6 flex flex-col gap-2">
                <Segmented
                  label="Egress mode"
                  items={modes}
                  value={current().mode}
                  density="md"
                  onValueChange={(mode) => {
                    if (!savingMode()) void saveMode(mode)
                  }}
                />
                <p class="text-sm text-ink-muted">{meaning()}</p>
                <p class="text-xs text-ink-muted">Matching deny rules take precedence over matching allows. Changes govern new connections after the proxy refreshes (normally within 30 seconds).</p>
              </div>
              <section aria-label="Protected provider hosts" class="mb-6 flex flex-col gap-2 rounded-xl border border-line bg-surface p-3">
                <h2 class="text-sm font-medium text-ink">Protected provider hosts</h2>
                <p class="text-xs text-ink-muted">Provider API hosts are blocked automatically in both modes. Configured sign-in hosts for agents using personal provider accounts are handled by their agent policy. Internal network restrictions still apply.</p>
                <Show when={current().providerHosts.length > 0} fallback={<p class="text-xs text-ink-subtle">No provider hosts listed.</p>}>
                  <ul class="flex flex-wrap gap-2">
                    <For each={current().providerHosts}>{(name) => <li class="break-all rounded-lg border border-line px-2 py-1 font-mono text-xs text-ink-muted">{name}</li>}</For>
                  </ul>
                </Show>
              </section>
              <Show when={error()}>
                {(message) => (
                  <div class="mb-3">
                    <RowError message={message()} />
                  </div>
                )}
              </Show>
              <Show
                when={current().rules.length > 0 || drafting()}
                fallback={<Empty icon="globe" message="No egress rules yet." />}
              >
                <DataTable
                  label="Egress rules"
                  columns={columns}
                  rows={rows()}
                  rowKey={(rule) => rule.key}
                  footer={drafting() ? draftRow() : undefined}
                />
              </Show>
            </>
          )}
        </Show>
      </Show>
    </Page>
  )
}
