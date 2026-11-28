import { useWindowEvent } from "@loftbox/shared/effects"
import { createAdminApi, type AdminApi } from "./http.ts"
import { AgentsPage } from "./pages/agents.tsx"
import { TenantsPage } from "./pages/tenants.tsx"
import { pageFromPath, pagePath, Shell, type Page } from "./shell.tsx"
import { createSignal, Show, untrack } from "solid-js"

export function App(props: { api?: AdminApi }) {
  const api = untrack(() => props.api ?? createAdminApi())
  const [page, setPage] = createSignal<Page>(pageFromPath(window.location.pathname))
  const [email, setEmail] = createSignal("")

  void api
    .me()
    .then((me) => setEmail(me.email))
    .catch(() => setEmail(""))

  useWindowEvent("popstate", () => setPage(pageFromPath(window.location.pathname)))

  const navigate = (next: Page) => {
    window.history.pushState({}, "", pagePath(next))
    setPage(next)
  }

  return (
    <Shell page={page()} email={email()} onNavigate={navigate}>
      <Show when={page() === "agents"} fallback={<TenantsPage api={api} />}>
        <AgentsPage api={api} />
      </Show>
    </Shell>
  )
}
