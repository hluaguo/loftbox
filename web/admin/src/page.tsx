import { DialogBackdrop, DialogContent } from "@ui-sdk/solid/dialog"
import { cls } from "@loftbox/shared/ui/cls"
import { ErrorNotice } from "@loftbox/shared/ui/error-notice"
import { Icon, type IconName } from "@loftbox/shared/ui/icon"
import { Button } from "@loftbox/shared/ui/button"
import type { JSX } from "@solidjs/web"
import { Show } from "solid-js"

export function Page(props: { title: string; action?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="flex min-h-0 flex-1 flex-col">
      <header class="mb-6 flex items-center gap-3">
        <h1 class="min-w-0 flex-1 text-xl font-semibold tracking-tight text-ink">{props.title}</h1>
        {props.action}
      </header>
      {props.children}
    </section>
  )
}

export function LoadFailure(props: { message: string; onRetry: () => void }) {
  return (
    <ErrorNotice
      message={props.message}
      actions={
        <Button size="sm" variant="secondary" onClick={props.onRetry}>
          Try again
        </Button>
      }
    />
  )
}

export function Empty(props: { icon: IconName; message: string; action?: JSX.Element }) {
  return (
    <div class="flex flex-col items-center gap-3 rounded-xl border border-line px-6 py-14 text-center">
      <Icon name={props.icon} class="size-5 text-ink-subtle" />
      <p class="text-sm text-ink-muted">{props.message}</p>
      <Show when={props.action}>{props.action}</Show>
    </div>
  )
}

export function RowError(props: { message: string }) {
  return (
    <p role="alert" class="mt-1 text-xs text-danger">
      {props.message}
    </p>
  )
}


export { Dialog as Drawer, DialogClose as DrawerClose, DialogTitle as DrawerTitle } from "@ui-sdk/solid/dialog"

export function DrawerBackdrop() {
  return <DialogBackdrop class="ui-dialog-backdrop fixed inset-0 z-30 bg-scrim" />
}

export function DrawerContent(props: { class: string; children: JSX.Element }) {
  return <DialogContent class={cls("ui-sheet-end fixed inset-y-0 end-0 start-auto z-40 m-0 flex h-full flex-col border-s border-line bg-raised shadow-pop", props.class)}>{props.children}</DialogContent>
}
