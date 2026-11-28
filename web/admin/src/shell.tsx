import { cls } from "@loftbox/shared/ui/cls"
import { Icon, type IconName } from "@loftbox/shared/ui/icon"
import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"

export type Page = "tenants" | "agents"

type Destination = {
  readonly page: Page
  readonly label: string
  readonly icon: IconName
  readonly href: string
}

type Planned = {
  readonly label: string
  readonly icon: IconName
}

const destinations: readonly Destination[] = [
  { page: "tenants", label: "Tenants", icon: "table", href: "/admin/tenants" },
  { page: "agents", label: "Agents", icon: "spark", href: "/admin/agents" },
]

const planned: readonly Planned[] = [
  { label: "Models & budgets", icon: "layers" },
  { label: "Egress", icon: "globe" },
  { label: "Activity", icon: "listChecks" },
]

export function pageFromPath(pathname: string): Page {
  return pathname.replace(/\/+$/, "").endsWith("/agents") ? "agents" : "tenants"
}

export function pagePath(page: Page): string {
  return page === "agents" ? "/admin/agents" : "/admin/tenants"
}

export function Shell(props: {
  page: Page
  email: string
  onNavigate: (page: Page) => void
  children: JSX.Element
}) {
  const row = "flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] font-medium"
  return (
    <div class="flex min-h-dvh bg-surface">
      <aside class="flex w-64 shrink-0 flex-col border-r border-line bg-sunken">
        <div class="flex h-14 shrink-0 items-center gap-2 px-4">
          <span class="grid size-6 place-items-center rounded-lg bg-accent-soft text-accent-ink">
            <Icon name="layers" class="size-3.5" />
          </span>
          <span class="text-sm font-medium text-ink">Loftbox</span>
          <span class="text-xs text-ink-subtle">Admin</span>
        </div>
        <nav aria-label="Admin" class="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
          <For each={destinations}>
            {(destination) => (
              <a
                href={destination.href}
                aria-current={props.page === destination.page ? "page" : undefined}
                class={cls(
                  row,
                  props.page === destination.page ? "bg-hover text-ink" : "text-ink-muted hover:bg-hover hover:text-ink",
                )}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  props.onNavigate(destination.page)
                }}
              >
                <Icon name={destination.icon} class="text-ink-subtle" />
                {destination.label}
              </a>
            )}
          </For>
          <For each={planned}>
            {(destination) => (
              <button type="button" disabled class={cls(row, "cursor-default text-ink-subtle disabled:opacity-55")}>
                <Icon name={destination.icon} />
                {destination.label}
              </button>
            )}
          </For>
        </nav>
        <div class="shrink-0 border-t border-line px-4 py-3">
          <Show when={props.email.length > 0}>
            <div class="truncate text-xs text-ink-subtle">{props.email}</div>
          </Show>
          <form method="post" action="/logout" class="mt-1.5">
            <button
              type="submit"
              class="ui-button-frame ui-btn-ghost inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium"
            >
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <main class="flex min-h-dvh min-w-0 flex-1 flex-col overflow-y-auto">
        <div class="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-8">{props.children}</div>
      </main>
    </div>
  )
}
