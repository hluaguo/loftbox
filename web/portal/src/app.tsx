import { Match, Switch } from "solid-js"
import type { PortalApi } from "./api.ts"
import { Denied } from "./denied.tsx"
import { SignIn } from "./sign-in.tsx"
import { Wake } from "./wake.tsx"

function navigate(url: string) {
  window.location.assign(url)
}

export function App(props: {
  path?: string
  query?: string
  navigate?: (url: string) => void
  api?: PortalApi
}) {
  const path = () => props.path ?? window.location.pathname
  const query = () => props.query ?? window.location.search
  const go = (url: string) => (props.navigate ? props.navigate(url) : navigate(url))
  return (
    <Switch fallback={<SignIn query={query()} api={props.api} />}>
      <Match when={path() === "/wake"}>
        <Wake navigate={go} api={props.api} />
      </Match>
      <Match when={path() === "/admin/denied"}>
        <Denied onOpenWorkspace={() => go("/")} />
      </Match>
    </Switch>
  )
}
