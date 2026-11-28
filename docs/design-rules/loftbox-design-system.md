# Loftbox Design System Index

Navigation index, surface inventory, shared UI component map, and settled design decisions. Rules and visual values live in [DESIGN.md](DESIGN.md) and [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css).

---

## Document Index

| Document | Scope |
| --- | --- |
| [README.md](README.md) | Entry index: the task-by-task route into these documents |
| [DESIGN.md](DESIGN.md) | The visual, layer, typography, component, microcopy, and interaction rules |
| [token-decision-table.md](token-decision-table.md) | Semantic tokens, Light/Dark OKLCH values, pairings, and contrast/lint rules |
| [cindy-study.md](cindy-study.md) | What Loftbox adopts, adapts, and leaves out from Cindy's UX, and why |
| [../product-rules/PRINCIPLES.md](../product-rules/PRINCIPLES.md) | Product & UX principles, 7-question feature gate, Core vs. Skill vs. Plugin division |
| [../product-rules/userflows.md](../product-rules/userflows.md) | End-to-end userflows (Flows 1–8) |

---

## Surface Inventory

| Package | Origin | Status | Stubbed Seams (`loftd.*`) | Entry / Key Files |
| --- | --- | --- | --- | --- |
| `web/shared` | Shared library | Active | `stubbed()`, `stubsOf()`, `stubRegistry()` | [theme.css](../../web/shared/src/theme/theme.css), [effects.ts](../../web/shared/src/effects.ts), [protocol.ts](../../web/shared/src/api/protocol.ts), [ui/](../../web/shared/src/ui/) |
| `web/workspace` | Workspace (`workspaceUrl/`) | Prototype | `sessions`, `files`, `desktop`, `terminal`, `status` | [app.tsx](../../web/workspace/src/app.tsx), [workspace.ts](../../web/workspace/src/state/workspace.ts), [conversation.tsx](../../web/workspace/src/views/conversation.tsx), [activity.tsx](../../web/workspace/src/views/activity.tsx), [sidebar.tsx](../../web/workspace/src/views/sidebar.tsx) |
| `web/portal` | Portal (`publicUrl/`) | Built | [admin-and-signin.md](admin-and-signin.md) | Sign-in rows, the signed-out and error lines, and `/wake` until the workspace starts |
| `web/desktop` | Workspace (`workspaceUrl/desktop/`) | Built | — | One full-bleed noVNC surface, one status line and one Reconnect button: [app.tsx](../../web/desktop/src/app.tsx), [session.ts](../../web/desktop/src/session.ts), [rfb.ts](../../web/desktop/src/rfb.ts) |
| `web/admin` | Portal (`publicUrl/admin/*`) | Built | — | Five pages in [admin-and-signin.md](admin-and-signin.md): Tenants, Agents, Models & budgets, Egress, Activity |

---

## Shared UI Primitive Map (`web/shared/src/ui/`)

| Loftbox Component | File | `@ui-sdk/solid` Primitive(s) | Notes |
| --- | --- | --- | --- |
| `Badge`, `StatusDot` | [badge.tsx](../../web/shared/src/ui/badge.tsx) | — | Pill labels (`xs`/`sm`/`md`) and status tones; `outline` trades 1 px padding for `border-line`; `motion-reduce:animate-none` when pulsing |
| `Button`, `IconButton` | [button.tsx](../../web/shared/src/ui/button.tsx) | `Button`, `Tooltip` | Pill controls (`xs`–`lg`) with `.ui-button-frame::before` press-inset & swap-color states; `IconButton` uses `aria-disabled` + guarded `onClick` so disabled tooltip triggers stay focusable |
| `Disclosure` | [disclosure.tsx](../../web/shared/src/ui/disclosure.tsx) | `Collapsible` | Inner `8px` trigger with rotating chevron indicator for work steps and plans |
| `EmptyState` | [empty-state.tsx](../../web/shared/src/ui/empty-state.tsx) | — | Centered empty state with an icon, an `h2` title, and one muted line |
| `ErrorNotice` | [error-notice.tsx](../../web/shared/src/ui/error-notice.tsx) | `Collapsible` | Neutral `12px` error card with small `text-danger` icon and collapsible monospace details (never red-filled banners) |
| `Icon`, `Spinner` | [icon.tsx](../../web/shared/src/ui/icon.tsx) | — | `1.5` stroke inline SVG icon set; compositor-only `Spinner` rotating an HTML wrapper around a static SVG |
| `useStickToBottom`, `useNow`, `useTimeout`, `useExpiries` | [effects.ts](../../web/shared/src/effects.ts) | — | Self-cleaning reactive helpers: scroll pinning with a `pinned()` signal for the jump chip, a ticking clock for live elapsed time, a cancel-on-unmount timer, and per-key timers behind the rail's five-second Undo |
| `ActionMenu` | [menu.tsx](../../web/shared/src/ui/menu.tsx) | `Menu` | Top-layer `12px` menu panel (`shadow-pop`) with `8px` highlighted rows |
| `Segmented` | [segmented.tsx](../../web/shared/src/ui/segmented.tsx) | `SegmentedControl` | Borderless pill track (`bg-segmented-track`), sliding `bg-raised shadow-segmented` pill indicator, `xs`–`lg` density presets |
| `ChoiceSelect` | [select.tsx](../../web/shared/src/ui/select.tsx) | `Select` | Pill trigger opening a `12px` listbox panel (`shadow-pop`) with `8px` rows |
| `SplitView` | [split.tsx](../../web/shared/src/ui/split.tsx) | `Resizable` | Main + collapsible side pane split with keyboard-accessible handle |
| `StubNotice` | [stub-notice.tsx](../../web/shared/src/ui/stub-notice.tsx) | `Popover` | Lists active `stubbed()` seams from `stubsOf(loftd)` |
| `LiveStatus` | [status.tsx](../../web/shared/src/ui/status.tsx) | — | One polite `<output>` per surface (its implicit `role="status"`) for a state that changes without a pointer: one sentence per state, empty at first paint, and a value that returns to the opening word is not re-announced |
| `PaneTabs` | [tabs.tsx](../../web/shared/src/ui/tabs.tsx) | `Tabs` (`TabsTabIcon`) | Underline tabs on `border-b border-line`; supports `keepMounted` panels (`hidden ... data-selected:flex`) |

---

## Workspace View Components (`web/workspace/src/views/`)

| Component | File | Built on | Notes |
| --- | --- | --- | --- |
| `Turn`, `UserMessage`, `ReplyActions` | conversation.tsx | `IconButton` | Agent mark column + blocks; Copy → Copied |
| `Conversation`, `findMatches` | conversation.tsx | `Input`, `IconButton` | Transcript, cite pill and jump chip, plus the `mod+F` find bar: count of rendered matches, `Enter`/`Shift+Enter` stepping, `Esc` returns focus |
| `WorkBlock`, `ToolRow`, `ThoughtRow` | activity.tsx | `Button`, `Collapsible` | Live ticker, latest-5 preview, guide rail, expandable rows, `Watch` pill |
| `Deliverables` | conversation.tsx | `Button` | Grouped files card with type tags and Show N more; says when a reply's writes could not all be attributed |
| `PermissionCard` | conversation.tsx | `Button` | Approval trust surface; settles to one row |
| `PlanPill`, `QueuePanel` | conversation.tsx | `Collapsible`, `IconButton` | Composer-stack status rows; the plan pill stays readable and says `Ended` once its turn stops |
| `Composer` | conversation.tsx | `FileInput` + `FileInputDropzone`, `Textarea`, `ChoiceSelect` | Drop/paste/pick attachments, mode (also `Shift+Tab`), model, Stop, Send/Queue; `Enter` sends only where the pointer is fine |
| `Welcome` | conversation.tsx | `Button` | Suggestion rows fill the composer; hover preview; shuffle |
| `Sidebar`, `TaskRow`, `WorkspaceFooter` | sidebar.tsx | `Button`, `Input`, `Menu`, `Popover` | Needs you / Working / Recent; search; silent footer popover; a five-second "Moved to Settled · Undo" in the row after a settle |

## Decision Log

| Date | Decision | Rationale |
| --- | --- | --- |
| 2026-11-27 | Adopt Solid 2 + `@ui-sdk/solid` + Tailwind v4 design system in `web/shared` | Consistent ARIA, keyboard, top-layer popups, and `createAgent` testability with zero runtime style leakage |
| 2026-11-27 | Mark prototype backend seams via `stubbed()` / `stubsOf()` in code | Repo bans comments (`no-comments`); runtime registry lets UI and tests verify exact remaining stubs |
| 2026-11-27 | Use `aria-disabled` on `IconButton` (`TooltipTrigger`) | Enforced by `__UI_SDK_STRICT__` so disabled icon buttons stay focusable and show tooltips |
| 2026-11-27 | Hide `keepMounted` tab panels with `hidden ... data-selected:flex` | Tailwind v4 `flex` overrides `[hidden]`; keeps Desktop and Terminal mounted without visual bleed-through |
| 2026-11-28 | Eliminate `/wake` interstitial; enter `web/workspace` immediately and wake VM in background | Matches Cindy principle of absorbing VM lifecycle behind the scenes while preserving origin isolation (P8) |
| 2026-11-28 | Adopt Cindy-style `docs/design-rules/` & `docs/product-rules/` structure | Separates stable visual/token contracts from general-workspace userflows and product principles |
| 2026-11-28 | Adopt Workspace Palette + Cindy Component Architecture | Keeps crisp cool-neutral workspace OKLCH palette (Light hue 255 / Dark hue 260, cobalt accent) while adopting Cindy's pill buttons, `::before` press-inset & swap-color states, underline tabs, 4-tier radii, neutral `ErrorNotice` card, and shadowless in-page cards |
| 2026-11-28 | Adopt Cindy's conversation UX (work group, grouped files card, plan pill, message queue, attention-first task rail, fill-not-send suggestions, silent workspace footer); rename Chat → Task | Cindy's interaction model fits general work once the developer parts are dropped; details and rejected patterns in [cindy-study.md](cindy-study.md) |
| 2026-11-28 | Right pane starts closed; opens from deliverables, `Watch`, or the header toggle | Flow 2: a blank task shouldn't give half the screen to an idle desktop |
| 2026-11-28 | Client applies session events only for attached tasks and closes stale approvals at turn end | Fixes partial replay and resurrected approvals after reload; the protocol has no resolve message |
| 2026-11-29 | Announcements go through `LiveStatus`, one polite region per surface | Connector state, sign-in state, `Copied`/`Couldn't copy` and uploads changed silently; the region is empty at first paint (so nothing is read on load) and a value returning to its opening word is not re-announced, because a failure already speaks through `ErrorNotice`'s `role="alert"` |
