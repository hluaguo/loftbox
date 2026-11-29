import solid from "@solidjs/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vitest/config"
import type { ProxyOptions } from "vite"
import { readFileSync } from "node:fs"
import type { GatewayModel } from "./src/http.ts"

declare module "vitest" {
  export interface ProvidedContext {
    catalogModels: GatewayModel[]
  }
}

function catalogModels(): GatewayModel[] {
  const source = process.env.LOFTBOX_TEST_PRICES_FILE ?? new URL("../../gateway/prices.json", import.meta.url)
  const raw = readFileSync(source, "utf8")
  const catalog = JSON.parse(raw) as { models: GatewayModel[] }
  return catalog.models.filter((model) => model.id === "claude-haiku-5-5" || model.id === "gpt-4o-mini")
}

const host = "portal.loftbox.localhost:8080"

const proxied: ProxyOptions = {
  target: "http://127.0.0.1:8080",
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on("proxyReq", (req) => req.setHeader("host", host))
  },
}

const proxyPaths = ["/api/", "/logout"]

export default defineConfig(({ mode }) => ({
  plugins: [solid(), tailwindcss()],
  optimizeDeps: { exclude: ["@ui-sdk/core"] },
  server: {
    host: "portal.loftbox.localhost",
    port: 5173,
    strictPort: true,
    allowedHosts: ["portal.loftbox.localhost"],
    proxy: Object.fromEntries(proxyPaths.map((path) => [path, proxied])),
  },
  test: {
    provide: { catalogModels: mode === "test" ? catalogModels() : [] },
    environment: "happy-dom",
    environmentOptions: {
      happyDOM: {
        settings: {
          enableIframePageLoading: true,
          navigation: {
            disableChildFrameNavigation: true,
          },
        },
      },
    },
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
  },
}))
