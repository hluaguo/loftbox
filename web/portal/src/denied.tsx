import { ProductMark } from "./mark.tsx"

export function Denied(props: { onOpenWorkspace: () => void }) {
  return (
    <main class="grid min-h-dvh place-items-center bg-canvas px-6 py-12">
      <div class="flex w-full max-w-sm flex-col items-center gap-6">
        <div class="flex flex-col items-center gap-2">
          <ProductMark />
          <p class="text-center text-sm text-ink">This page is for workspace admins.</p>
          <p class="text-center text-sm text-ink-muted">Please reach out to your admin if you need access.</p>
        </div>
        <button
          type="button"
          class="ui-button-frame ui-btn-secondary inline-flex h-9 items-center justify-center rounded-full px-4 text-[13px] font-medium"
          onClick={() => props.onOpenWorkspace()}
        >
          Open your workspace
        </button>
      </div>
    </main>
  )
}
