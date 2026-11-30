import { cls } from "@loftbox/shared/ui/cls"
import { Button } from "@ui-sdk/solid/button"
import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"

export type Column<T> = {
  readonly key: string
  readonly header: string
  readonly align?: "start" | "end"
  readonly cell: (row: T) => JSX.Element
}

export function DataTable<T>(props: {
  label: string
  columns: readonly Column<T>[]
  rows: readonly T[]
  rowKey: (row: T) => string
  openLabel?: (row: T) => string
  onOpen?: (row: T) => void
  openOnRowPress?: boolean
  footer?: JSX.Element
}) {
  const open = (row: T) => props.onOpen?.(row)
  return (
    <div class="min-w-0 max-w-full overflow-x-auto rounded-xl border border-line bg-surface">
      <table aria-label={props.label} class="w-full border-collapse">
        <thead>
          <tr class="border-b border-line">
            <For each={props.columns}>
              {(column) => (
                <th
                  scope="col"
                  class={cls(
                    "h-9 px-4 text-xs text-ink-subtle first:sticky first:start-0 first:z-1 first:bg-surface",
                    column.align === "end" ? "text-right" : "text-left",
                  )}
                >
                  {column.header}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {(row) => (
              <tr
                data-row={props.rowKey(row)}
                onClick={(event) => {
                  if (!props.openOnRowPress) return
                  const target = event.target
                  if (target instanceof Element && target.closest("button, a, input, textarea, select, [contenteditable]")) return
                  open(row)
                }}
                class={cls("group/row border-b border-line last:border-0", props.openOnRowPress && "cursor-pointer transition-colors hover:bg-hover motion-reduce:transition-none")}
              >
                <For each={props.columns}>
                  {(column, index) => (
                    <td
                      class={cls(
                        "px-4 py-3 text-[13px] text-ink first:sticky first:start-0 first:bg-surface",
                        column.align === "end" && "text-right tabular-nums",
                        props.openOnRowPress && "first:group-hover/row:bg-hover",
                      )}
                    >
                      <Show when={index() === 0 && props.onOpen !== undefined} fallback={column.cell(row)}>
                        <Button
                          type="button"
                          aria-label={props.openLabel?.(row)}
                          onClick={(event) => {
                            event.stopPropagation()
                            open(row)
                          }}
                          class="max-w-full truncate rounded text-start font-medium text-ink hover:underline"
                        >
                          {column.cell(row)}
                        </Button>
                      </Show>
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
        <Show when={props.footer}>
          <tfoot>{props.footer}</tfoot>
        </Show>
      </table>
    </div>
  )
}

export function TableSkeleton(props: { label: string; columns: number; rows?: number }) {
  return (
    <div class="overflow-hidden rounded-xl border border-line bg-surface">
      <output class="sr-only">{props.label}</output>
      <div aria-hidden="true" class="animate-pulse motion-reduce:animate-none">
        <div class="flex h-9 items-center gap-6 border-b border-line px-3">
          <For each={Array.from({ length: props.columns })}>
            {() => <div class="h-2.5 w-16 rounded-full bg-chip" />}
          </For>
        </div>
        <For each={Array.from({ length: props.rows ?? 3 })}>
          {() => (
            <div class="flex h-11 items-center gap-6 border-b border-line px-3 last:border-0">
              <For each={Array.from({ length: props.columns })}>
                {() => <div class="h-3 w-24 rounded-full bg-chip" />}
              </For>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
