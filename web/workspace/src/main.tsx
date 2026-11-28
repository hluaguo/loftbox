import { render } from "@solidjs/web"
import { App } from "./app.tsx"
import { createLiveLoftd } from "./live.ts"
import { LoftdContext } from "./loftd-context.ts"

const root = document.getElementById("app")
if (!root) throw new Error("missing #app")
render(
  () => (
    <LoftdContext value={createLiveLoftd()}>
      <App />
    </LoftdContext>
  ),
  root,
)
