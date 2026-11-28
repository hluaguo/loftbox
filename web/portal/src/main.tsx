import { render } from "@solidjs/web"
import { App } from "./app.tsx"

const root = document.getElementById("app")
if (!root) throw new Error("missing #app")
render(() => <App />, root)
