import { untrack } from "solid-js"
import { cls } from "./cls.tsx"

export function LiveStatus(props: { message: string; class?: string }) {
  const opening = untrack(() => props.message)
  return (
    <output aria-live="polite" aria-atomic="true" class={cls("sr-only", props.class)}>
      {props.message === opening ? "" : props.message}
    </output>
  )
}
