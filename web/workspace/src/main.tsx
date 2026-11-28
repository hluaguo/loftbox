import { render } from "@solidjs/web"
import { App } from "./app.tsx"
import { LoftdContext } from "./loftd-context.ts"
import { createLoftd } from "./loftd.ts"

const root = document.getElementById("app")
if (!root) throw new Error("missing #app")
render(
  () => (
    <LoftdContext value={createLoftd()}>
      <App />
    </LoftdContext>
  ),
  root,
)
