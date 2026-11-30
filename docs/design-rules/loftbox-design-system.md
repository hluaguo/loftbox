# Loftbox Design System Index

Navigation index, surface inventory, and shared UI component map. Rules and visual values live in [DESIGN.md](DESIGN.md) and [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css).

---

## Document Index


| Document                                                         | Scope                                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [README.md](README.md)                                           | Entry index: the task-by-task route into these documents                             |
| [DESIGN.md](DESIGN.md)                                           | The visual, layer, typography, component, microcopy, and interaction rules           |
| [token-decision-table.md](token-decision-table.md)               | Semantic tokens, Light/Dark OKLCH values, pairings, and contrast/lint rules          |
| [../product-rules/PRINCIPLES.md](../product-rules/PRINCIPLES.md) | Product & UX principles, 7-question feature gate, Core vs. Skill vs. Plugin division |
| [../product-rules/userflows.md](../product-rules/userflows.md)   | End-to-end userflows (Flows 1–9)                                                     |


---

## Surface Inventory


| Package         | Origin                              | Status | Entry / Key Files                                                                                                                                                                                                                                                                                |
| --------------- | ----------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `web/shared`    | Shared library                      | Active | [theme.css](../../web/shared/src/theme/theme.css), [effects.ts](../../web/shared/src/effects.ts), [protocol.ts](../../web/shared/src/api/protocol.ts), [ui/](../../web/shared/src/ui/)                                                                                                           |
| `web/workspace` | Workspace (`workspaceUrl/`)         | Built  | [app.tsx](../../web/workspace/src/app.tsx), [workspace.ts](../../web/workspace/src/state/workspace.ts), [conversation.tsx](../../web/workspace/src/views/conversation.tsx), [activity.tsx](../../web/workspace/src/views/activity.tsx), [sidebar.tsx](../../web/workspace/src/views/sidebar.tsx) |
| `web/portal`    | Portal (`publicUrl/`)               | Built  | [admin-and-signin.md](admin-and-signin.md): sign-in rows, the signed-out and error lines, and `/wake` until the workspace starts                                                                                                                                                                 |
| `web/desktop`   | Workspace (`workspaceUrl/desktop/`) | Built  | One full-bleed noVNC surface, one status line and one Reconnect button: [app.tsx](../../web/desktop/src/app.tsx), [session.ts](../../web/desktop/src/session.ts), [rfb.ts](../../web/desktop/src/rfb.ts)                                                                                         |
| `web/admin`     | Portal (`publicUrl/admin/*`)        | Built  | Six pages in [admin-and-signin.md](admin-and-signin.md): Tenants, Agents, Sessions, Models & budgets, Egress, Activity                                                                                                                                                                           |


---

## Shared UI Primitive Map (`web/shared/src/ui/`)


| Loftbox Component                                         | File                                                         | `@ui-sdk/solid` Primitive(s)            | Notes                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Badge`, `StatusDot`                                      | [badge.tsx](../../web/shared/src/ui/badge.tsx)               | —                                       | Pill labels (`xs`/`sm`/`md`) and status tones; `outline` trades 1 px padding for `border-line`; `motion-reduce:animate-none` when pulsing                                                                                          |
| `Button`, `IconButton`                                    | [button.tsx](../../web/shared/src/ui/button.tsx)             | `Button`, `Tooltip`                     | 8px controls (`xs`–`lg`, `shape="round"` for Send and Stop) with `.ui-button-frame::before` press-inset & swap-color states; `IconButton` uses `aria-disabled` + guarded `onClick` so disabled tooltip triggers stay focusable, and `.ui-tooltip-motion` on its hint |
| `Disclosure`                                              | [disclosure.tsx](../../web/shared/src/ui/disclosure.tsx)     | `Collapsible`                           | Inner `8px` trigger with rotating chevron indicator and `.ui-collapsible-panel` height motion for work steps and plans                                                                                                             |
| `EmptyState`                                              | [empty-state.tsx](../../web/shared/src/ui/empty-state.tsx)   | —                                       | Centered empty state with an icon, an `h2` title, and one muted line                                                                                                                                                               |
| `ErrorNotice`                                             | [error-notice.tsx](../../web/shared/src/ui/error-notice.tsx) | `Collapsible`                           | Neutral `12px` error card that arrives with `.ui-enter`, small `text-danger` icon, and collapsible monospace details on `.ui-collapsible-panel` (never red-filled banners)                                                         |
| `Icon`, `Spinner`                                         | [icon.tsx](../../web/shared/src/ui/icon.tsx)                 | —                                       | `1.5` stroke inline SVG icon set; compositor-only `Spinner` rotating an HTML wrapper around a static SVG                                                                                                                           |
| `useStickToBottom`, `useNow`, `useTimeout`, `useExpiries` | [effects.ts](../../web/shared/src/effects.ts)                | —                                       | Self-cleaning reactive helpers: scroll pinning with a `pinned()` signal for the jump chip, a ticking clock for live elapsed time, a cancel-on-unmount timer, and per-key timers behind the rail's five-second Undo                 |
| `ActionMenu`                                              | [menu.tsx](../../web/shared/src/ui/menu.tsx)                 | `Menu`                                  | Top-layer `12px` menu panel (`.ui-popover-motion`, `shadow-pop`) with `8px` highlighted rows on the 4 px grid (`px-2 py-1`)                                                                                                        |
| `Segmented`                                               | [segmented.tsx](../../web/shared/src/ui/segmented.tsx)       | `SegmentedControl`                      | Borderless `8px` track (`bg-segmented-track`), sliding `bg-raised shadow-segmented` indicator, `xs`–`lg` density presets                                                                                                       |
| `ChoiceSelect`                                            | [select.tsx](../../web/shared/src/ui/select.tsx)             | `Select`                                | `8px` trigger with a chevron that turns on `data-open`, opening a `12px` listbox panel (`.ui-popover-motion`, `shadow-pop`) with `8px` rows and a `.ui-icon-pop` check                                                              |
| `SplitView`                                               | [split.tsx](../../web/shared/src/ui/split.tsx)               | `Resizable`                             | Main + collapsible side pane split with keyboard-accessible handle                                                                                                                                                                 |
| `LiveStatus`                                              | [status.tsx](../../web/shared/src/ui/status.tsx)             | —                                       | One polite `<output>` per surface (its implicit `role="status"`) for a state that changes without a pointer: one sentence per state, empty at first paint, and a value that returns to the opening word is not re-announced        |
| `PaneTabs`, `SlidingTabIndicator` | [tabs.tsx](../../web/shared/src/ui/tabs.tsx) | `Tabs` (`TabsTabIcon`, `TabsIndicator`) | Pill tabs over one shared sliding `.ui-tab-indicator` for `PaneTabs` and `MainTabs`; supports `keepMounted` panels (`hidden ... data-selected:flex`) |
| `Panel` | [panel.tsx](../../web/shared/src/ui/panel.tsx) | — | The inset `rounded-xl border-line bg-surface` frame of the workspace main area, the right pane and the admin page |
| `Mark` | [mark.tsx](../../web/shared/src/ui/mark.tsx) | — | The neutral product tile in the rail, admin and sign-in |
| `useClipboard`, `ClipboardContext` | [clipboard.tsx](../../web/shared/src/ui/clipboard.tsx) | — | Copy that reports success or failure, replaceable in tests |
| `useWorkspaceLayout`, `deriveWorkspaceLayout` | [layout.tsx](../../web/shared/src/ui/layout.tsx) | — | The `compact`, `medium` and `expanded` layouts by window width |
| `cls` | [cls.tsx](../../web/shared/src/ui/cls.tsx) | — | Joins class names and drops empty ones |


---

## Workspace View Components (`web/workspace/src/views/`)


| Component                               | File             | Built on                                                      | Notes                                                                                                                                          |
| --------------------------------------- | ---------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `Turn`, `UserMessage`, `ReplyActions`   | conversation.tsx | `IconButton`                                                  | Keyed block column, no avatar; Copy → Copied                                                                                                      |
| `Conversation`, `findMatches`           | conversation.tsx | `Input`, `IconButton`                                         | Transcript, cite pill and jump chip, plus the `mod+F` find bar: count of rendered matches, `Enter`/`Shift+Enter` stepping, `Esc` returns focus |
| `WorkBlock`, `ToolRow`, `ThoughtRow`    | activity.tsx     | `Button`, `Collapsible`                                       | Live ticker, latest-5 preview, expandable rows, `Watch` pill                                                                       |
| `Deliverables`                          | conversation.tsx | `Button`                                                      | Grouped files card with type tags and Show N more; says when a reply's writes could not all be attributed                                      |
| `PermissionCard`                        | conversation.tsx | `Button`                                                      | Approval trust surface; settles to one row                                                                                                     |
| `PlanPill`, `QueuePanel`                | conversation.tsx | `Collapsible`, `IconButton`                                   | Rows of the tray joined to the composer; the plan pill stays readable and says `Ended` once its turn stops                                                  |
| `Composer`                              | conversation.tsx | `FileInput` + `FileInputDropzone`, `Textarea`, `ChoiceSelect` | Drop/paste/pick attachments, explicit approval mode, model, Stop, Send/Queue; `Enter` sends only where the pointer is fine                    |
| `Welcome`                               | conversation.tsx | `Button`                                                      | Suggestion rows fill the composer; hover preview; shuffle                                                                                      |
| `Sidebar`, `TaskRow`, `WorkspaceFooter` | sidebar.tsx      | `Button`, `Input`, `Menu`, `Popover`                          | Needs you / Working / Recent; search; silent footer popover; a five-second "Moved to Settled · Undo" in the row after a settle                 |
| `QuestionCard`, `HandoffCard`, `ScopePopover`, `BlockedNotice`, `LimitNotice` | cards.tsx | see DESIGN.md §4 | Questions, the desktop handoff, the workspace scope, and blocked or limited turns |
| `SidePane`, `FilePreview` | side-pane.tsx, file-preview.tsx | `SplitView`, `PaneTabs` | Desktop, Files and Terminal; the in-app viewer for a file |
| `MainTabs` | main-tabs.tsx | `Tabs` | Task, file and view tabs in the header strip |
| `Marketplace`, `AppMark`, `ToolsMenu` | marketplace.tsx, app-mark.tsx, tools-menu.tsx | see DESIGN.md §4 | Skills, web apps and admin connectors; the composer's Skills and apps menu |
| `Routines` | routines.tsx | see DESIGN.md §4 | Saved instructions and schedule reminders |
| `Settings`, `SignInCardBody` | settings.tsx, sign-in.tsx | see DESIGN.md §4 | Account, default agent and agent accounts |
| `RichText` | rich-text.tsx | — | Markdown in replies and previews |
