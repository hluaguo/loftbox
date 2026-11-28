import { render } from "@solidjs/web"
import { App } from "./app.tsx"
import { viewerRfb } from "./rfb.ts"

const root = document.getElementById("app")
if (!root) throw new Error("missing #app")
render(() => <App rfb={viewerRfb} />, root)
