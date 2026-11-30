import { useWindowEvent } from "@loftbox/shared/effects"
import { createAdminApi, type AdminApi } from "./http.ts"
import { ActivityPage } from "./pages/activity.tsx"
import { AgentsPage } from "./pages/agents.tsx"
import { EgressPage } from "./pages/egress.tsx"
import { ModelsPage } from "./pages/models.tsx"
import { SessionsPage } from "./pages/sessions.tsx"
import { TenantsPage } from "./pages/tenants.tsx"
import { pageFromPath, pagePath, Shell, type Page } from "./shell.tsx"
import { createSignal, Match, Switch, untrack } from "solid-js"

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
      <Switch>
        <Match when={page() === "agents"}>
          <AgentsPage api={api} />
        </Match>
        <Match when={page() === "sessions"}>
          <SessionsPage api={api} />
        </Match>
        <Match when={page() === "models"}>
          <ModelsPage api={api} />
        </Match>
        <Match when={page() === "egress"}>
          <EgressPage api={api} />
        </Match>
        <Match when={page() === "activity"}>
          <ActivityPage api={api} />
        </Match>
        <Match when={true}>
          <TenantsPage api={api} />
        </Match>
      </Switch>
    </Shell>
  )
}
