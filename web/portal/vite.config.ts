import solid from "@solidjs/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vitest/config"
import type { ProxyOptions } from "vite"

const host = "portal.loftbox.localhost:8080"

const proxied: ProxyOptions = {
  target: "http://127.0.0.1:8080",
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on("proxyReq", (req) => req.setHeader("host", host))
  },
}

const proxyPaths = ["/api/", "/login", "/callback", "/logout", "/wake", "/assets/"]

export default defineConfig({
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
})
