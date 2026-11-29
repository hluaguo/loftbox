import solid from "@solidjs/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vitest/config"
import type { ProxyOptions } from "vite"

const host = "ws.loftbox.localhost:8080"

const proxied: ProxyOptions = {
  target: "http://127.0.0.1:8080",
  changeOrigin: true,
  ws: true,
  configure: (proxy) => {
    const forward = (req: { setHeader(name: string, value: string): void }) => req.setHeader("host", host)
    proxy.on("proxyReq", forward)
    proxy.on("proxyReqWs", forward)
  },
}

const proxyPaths = ["/acp/ws", "/terminal/ws", "/desktop/", "/desktop/ws", "/files/", "/preview/", "/status", "/auth/"]

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  optimizeDeps: { exclude: ["@ui-sdk/core"] },
  server: {
    host: "ws.loftbox.localhost",
    port: 5173,
    strictPort: true,
    allowedHosts: ["ws.loftbox.localhost"],
    proxy: Object.fromEntries(proxyPaths.map((path) => [path, proxied])),
  },
  test: {
    css: true,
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
