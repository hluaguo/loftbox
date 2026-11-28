import solid from "@solidjs/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  optimizeDeps: { exclude: ["@ui-sdk/core"] },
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
