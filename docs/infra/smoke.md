# Live one-slot smoke test

Use `loftdev up --deepseek-key-file /private/path/key` with Nix, KVM, Go and pinned pnpm available. See [tooling](tooling.md) for credential handling. This boots a local host VM and one nested tenant workspace slot, not a production server. Demo Dex accounts are local test identities. Real DeepSeek calls incur provider charges.

A passing unit suite, stub response or static screenshot is not evidence that a live flow passed. Record the commit/worktree, model, viewport, browser, test account, exact outcome and relevant logs for each run. Keep credentials and session cookies out of reports and captures.

## Functional pass

- **Identity:** admitted login, denied outsider, invalid password, redirects between portal/workspace origins, account name, refresh, session expiry, logout, and refusal of authenticated APIs after logout.
- **Capacity and isolation:** Alice occupies the sole slot; Bob queues. Finish Alice's work and release the slot, then enter Bob's workspace. Confirm Alice's tasks/files are absent. Return to Alice and confirm her data persists. Check both normal idle shutdown and a deliberate guest restart.
- **Chat:** new task, model selection, streamed text/reasoning, long multiline response, scroll anchoring while at the bottom and while reading earlier content, cancellation, follow-up, task switching, reload and replay, and reconnect without duplicate prompts.
- **Tools and approvals:** allow once, deny, remembered approval, cancel during an approval, shell execution, workspace file write/read, failed tool, and readable outcome. Verify provider usage and gateway spend for live requests.
- **Documents and files:** upload, duplicate-name protection, nested directories, text editing, generated DOCX/XLSX/PPTX, preview and download, PDF/image/HTML previews, unsupported or oversized content, and deletion confirmation. Open downloaded Office files with an independent reader where available.
- **Desktop:** open read-only viewer, take control, keyboard/pointer input, hand back, agent computer-tool call, competing control from another tab, and reconnect after closing the controller. A text-only model cannot establish visual understanding from screenshots; report that limitation separately from the desktop transport result.
- **Terminal:** start, type, resize, switch tabs, return, disconnect/reconnect, exit, and confirm input is not duplicated.
- **Workspace:** configured connector and command discovery, prepare-only actions, empty tools, settings, agent switching when configured, persistent drafts, error recovery, and no restoration of retired Routines or app pins.

Only test provider-account login/vault flows when that agent is configured with a real account. Record unconfigured paths as not tested, not passed.

## Motion and rendering pass

Record short clips for login/wake, streaming, permission cards, document opening, desktop takeover, sidebar/tab changes, menus and logout. Capture light and dark appearances, a desktop viewport and a narrow viewport. Exercise reduced-motion preferences and keyboard navigation.

Inspect the decoded frames around each transition for blank flashes, double rendering, layout jumps, clipped text, misplaced focus, scroll jumps and persistent overlays. Check that streaming updates do not repeatedly move controls or pull the reader back to the bottom. Correlate visible pauses with frame timestamps and browser long tasks/requestAnimationFrame samples where available.

A recording can reveal visual discontinuities; its capture frame rate alone cannot prove that the application sustains the display's refresh rate. Report capture cadence, observed browser frame gaps and visual observations separately. Re-record any interaction changed by a fix.

## Evidence

Keep per-run captures, extracted frames, build logs and the pass/fail/not-tested matrix under ignored `.lab/smoke/`. Finish with `loftdev check`, a production web build, and a fresh test of every corrected flow. Do not call the deployment verified while a required live-model, VM or browser check remains blocked.
