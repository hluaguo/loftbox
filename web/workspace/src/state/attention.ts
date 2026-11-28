export type TaskStatus = "approval" | "waiting-user" | "unknown" | "failed" | "working" | "unread" | "settled" | "idle"

export const TASK_STATUS_RANK: Record<TaskStatus, number> = {
  approval: 0,
  "waiting-user": 1,
  unknown: 2,
  failed: 3,
  working: 4,
  unread: 5,
  idle: 6,
  settled: 7,
}

export type UnreadDecision = { readonly admit: true } | { readonly admit: false; readonly reason: "viewed-here" | "settled-folded" | "not-finished" }

export function admitUnread(input: {
  readonly activeId: string | null
  readonly sessionId: string
  readonly settled: boolean
  readonly wasBusy: boolean
  readonly nowBusy: boolean
}): UnreadDecision {
  if (!input.wasBusy || input.nowBusy) return { admit: false, reason: "not-finished" }
  if (input.activeId === input.sessionId) return { admit: false, reason: "viewed-here" }
  if (input.settled) return { admit: false, reason: "settled-folded" }
  return { admit: true }
}

export type FoldedList<T> = { readonly visible: readonly T[]; readonly hiddenCount: number }

export function foldNeedsYou<T extends { readonly id: string }>(
  items: readonly T[],
  isApproval: (item: T) => boolean,
  focusedId: string | null,
  cap = 5,
): FoldedList<T> {
  const approvals = items.filter(isApproval)
  const others = items.filter((item) => !isApproval(item))
  const ordered = [...approvals, ...others]
  const shown = Math.max(cap, approvals.length)
  if (ordered.length - shown < 2) return { visible: ordered, hiddenCount: 0 }
  const head = ordered.slice(0, shown)
  const focused = focusedId === null ? null : ordered.find((item) => item.id === focusedId)
  const visible = focused && !head.includes(focused) ? [...head, focused] : head
  return { visible, hiddenCount: ordered.length - visible.length }
}
