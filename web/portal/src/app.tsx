import { Show } from "solid-js"
import type { PortalApi } from "./api.ts"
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
    <Show when={path() === "/wake"} fallback={<SignIn query={query()} api={props.api} />}>
      <Wake navigate={go} api={props.api} />
    </Show>
  )
}
