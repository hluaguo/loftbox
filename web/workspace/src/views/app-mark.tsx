import { cls } from "@loftbox/shared/ui/cls"
import { Show } from "solid-js"
import { APP_MARKS } from "../state/app-marks.ts"
import type { CatalogApp } from "../state/apps.ts"

export function AppMark(props: { app: CatalogApp; class?: string }) {
  return (
    <Show
      when={APP_MARKS[props.app.id]}
      fallback={
        <span aria-hidden="true" class={cls("grid shrink-0 place-items-center text-sm font-semibold", props.class ?? "size-4")}>
          {props.app.name.charAt(0)}
        </span>
      }
    >
      {(path) => (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class={cls("shrink-0", props.class ?? "size-4")}>
          <path d={path()} />
        </svg>
      )}
    </Show>
  )
}
