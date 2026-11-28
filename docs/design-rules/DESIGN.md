# Loftbox Design System

Authoritative visual, layout, component, microcopy, and interaction specification for Loftbox web apps (`web/*`). Read the **Reading Route** below before editing UI, tokens, styles, or copy.

---

## Reading Route

| Task | Read First | Then |
| --- | --- | --- |
| Product scope, principles, or new feature | [PRINCIPLES.md](../product-rules/PRINCIPLES.md) | [userflows.md](../product-rules/userflows.md) |
| Page structure, sidebar, or split panes | [§5 Layout Principles](#5-layout-principles) | [§1 Visual Theme & Atmosphere](#1-visual-theme--atmosphere) |
| Adding or styling components | [§4 Component Standards](#4-component-standards) | [loftbox-design-system.md](loftbox-design-system.md) |
| Colors, dark/light mode, or contrast | [§2 Color Roles & Layer System](#2-color-roles--layer-system) | [token-decision-table.md](token-decision-table.md) & [theme.css](../../web/shared/src/theme/theme.css) |
| Font sizes, weights, or alignment | [§3 Typography & Scale](#3-typography--scale) | — |
| Keyboard, focus, motion, or agent-readiness | [§6 Interaction, Focus, Keyboard & Motion](#6-interaction-focus-keyboard--motion) | [.agents/skills/ui-sdk/SKILL.md](../../.agents/skills/ui-sdk/SKILL.md) |
| Labels, empty states, or error text | [§7 Voice & Microcopy](#7-voice--microcopy) | [userflows.md](../product-rules/userflows.md) |
| Prototype stubs, lint gates, or verification | [§8 Governance & Delivery Gate](#8-governance--delivery-gate) | [AGENTS.md](../../AGENTS.md) |
| Why a conversation pattern looks the way it does | [cindy-study.md](cindy-study.md) | [§4 Conversation Surfaces](#conversation-surfaces-conversationtsx-activitytsx) |
| Right pane, file preview, artifacts, connectors, skills, "Ask admin" | [workspace-pane-and-extensions.md](workspace-pane-and-extensions.md) | [§5 Layout Principles](#5-layout-principles) |

---

## 1. Visual Theme & Atmosphere

Loftbox pairs a **crisp, cool-neutral workspace palette** with **flat, structured component craft** designed for sustained general knowledge work—reading reports, reviewing tables, browsing alongside an agent—rather than developer IDE density.

- **Chrome recedes, work leads:** Neutral surfaces, 1 px hairlines, and flat cards frame the conversation, deliverable previews, and live browser without competing gradients or heavy drop shadows.
- **Color means state or primary intent:** Reserve cobalt accent and semantic hues strictly for primary actions, active selections, `caret-accent`, approvals, warnings, and compact status indicators. Idle UI and error banners stay on neutral surfaces.
- **Calm defaults, progressive disclosure:** Empty tasks stay focused; secondary metadata (VM stats, token cost, tool logs, technical error details, stub inventory) sits behind disclosures, popovers, and on-demand tabs.

---

## 2. Color Roles & Layer System

Canonical numeric definitions live in [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css) using one unified cool-neutral OKLCH family (hue `255` in Light mode, hue `260` in Dark mode) with cobalt `accent` (hue `262`). **Never hardcode hex, `rgb()`, `oklch()`, Tailwind palette utilities (`slate-*`, `blue-*`), or arbitrary color values in app or component code** (`loftbox-guard/no-raw-colors`).

### Three-Tier Layer Rule

| Tier | Token | Role |
| --- | --- | --- |
| **Base / Chrome** | `canvas`, `sunken` | App background (`canvas`), sidebar, recessed code/terminal/diff fills, attachment chips (`sunken`) |
| **Reading Surface** | `surface` | Main workspace reading column and side-pane reading surface |
| **Elevated / Interactive** | `raised`, `chip`, `hover`, `pressed`, `segmented-track` | Composer, user message bubbles, flat cards, approval panel, `ErrorNotice`, secondary buttons, active segmented pill, popups (`raised`); default pills/badges (`chip`); swap-color interaction states (`hover`, `pressed`); borderless segmented track (`segmented-track`) |
| **Hairline Border** | `line`, `line-strong`, `line-focus` | 1 px structural dividers (`line`), interactive control/card outlines (`line-strong`), and neutral composer focus outline (`line-focus`) |

- **Flat structure, hairline cards:** Structural regions (sidebar, conversation, right pane) and in-page cards (`Composer`, `Deliverables`, `PlanPill`, `QueuePanel`, `PermissionCard`, `ErrorNotice`, `DiffPreview`) use tonal contrast and 1 px hairlines with zero card drop shadows. Elevation shadows are strictly scoped to `--shadow-pop` (floating top-layer menus/selects/popovers/tooltips) and `--shadow-segmented` (active segmented-control pill).
- **Light / Dark parity:** Both modes are defined together in [theme.css](../../web/shared/src/theme/theme.css) (`@theme` for light, `@media (prefers-color-scheme: dark)` for dark). Every UI change must be visually checked in **both** modes.
- **Contrast targets:** Body and UI text MUST meet >= 4.5:1 against its rendered background; control borders, focus rings, icons, and state fills MUST meet >= 3:1.

---

## 3. Typography & Scale

| Role | Token / Classes | Use |
| --- | --- | --- |
| **Sans** | `--font-sans` | All UI copy, headings, labels, and prose |
| **Mono** | `--font-mono` | Terminal, file paths, code spans, diffs, error details, and stub identifiers |
| **Welcome display** | `text-2xl font-medium tracking-tight text-ink` | Blank-task greeting heading only (500 weight) |
| **Section / Dialog title** | `text-base font-semibold` or `text-sm font-semibold` | Popover titles (`StubNotice`), Markdown `h3` |
| **Pane / Card header** | `text-sm font-medium text-ink` | Top conversation header title, approval headline, deliverable filename |
| **Body & chat prose** | `text-sm/6 text-ink` | Conversation messages, rich text, list items |
| **Control & nav label** | `text-[13px] font-medium` / `text-xs font-medium` | Buttons, icon buttons, tabs, selects, sidebar rows, disclosure triggers |
| **Metadata & timestamps** | `text-xs text-ink-subtle tabular-nums` | File sizes, relative times, context/cost readouts |
| **Status / Micro badge** | `text-[10px]` / `text-[11px]` / `text-xs` (`font-medium`) | `Badge` pills (`xs` / `sm` / `md`) |

- Keep numeric comparisons (`tabular-nums`) aligned and right-aligned where columns compare values.
- Single-line titles (`truncate`) MUST sit inside `min-w-0 flex-1` containers so trailing badges, timestamps, and close/action buttons never wrap or squash.

---

## 4. Component Standards

All interactive primitives live in [web/shared/src/ui/](../../web/shared/src/ui/) and wrap [`@ui-sdk/solid`](https://ui-sdk.dev/docs). **Never hand-roll ARIA widgets** (`role="menu"`, `"dialog"`, `"tablist"`, `"listbox"`, `"separator"`, `"radiogroup"`).

### Buttons and Icon Buttons ([button.tsx](../../web/shared/src/ui/button.tsx))
- **Shape & sizes:** Controls default to full pills (`rounded-full`). Sizes are `xs` (`24px`), `sm` (`28px`), `md` (`32px`, default), and `lg` (`36px`). `shape="rounded"` (`rounded-lg`, 8px) is only for explicit inner-control exceptions.
- **Variants:** `primary` (one obvious affirmative action per group, e.g., *Send*, *Allow*, *Hand back*), `secondary` (*New chat*, *Take control*, *Upload files*, *Always allow*, suggestion pills), `subtle` (chip-filled neutral pill via `--color-chip`), `ghost` (quiet back-out actions like *Don't allow*, *Close*, *Details*), `danger` (irreversible destructive confirmation only—never Cancel).
- **Stationary hitbox & swap-color states:** `.ui-button-frame::before` renders the border/background layer behind labels, insetting `1px` on `:active` for enabled buttons (disabled under `prefers-reduced-motion: reduce`) while the hitbox itself stays stationary. Hover and pressed always swap semantic color tokens (`hover`, `pressed`, `accent-hover`, `accent-pressed`, `danger-hover`, `danger-pressed`)—never `opacity` hover. Disabled controls show `cursor-default` (ordinary arrow) and ignore hover/press.
- **Disabled tooltip rule:** Any `IconButton` wrapped in `Tooltip` MUST use `aria-disabled` + guarded `onClick` instead of native `disabled` so keyboard users can reach the button and read its tooltip (`__UI_SDK_STRICT__` enforces this).

### Badges ([badge.tsx](../../web/shared/src/ui/badge.tsx))
- Non-interactive pill labels (`rounded-full select-none`) in sizes `xs` (`10px`), `sm` (`11px`, default), and `md` (`12px`).
- Tones: `neutral` (`bg-chip text-ink-muted`), `outline` (`border border-line text-ink-muted` trading 1 px padding so height matches filled badges), `accent`, `success`, `warning`, `danger`. Never build clickable buttons out of `Badge`.

### Segmented Controls ([segmented.tsx](../../web/shared/src/ui/segmented.tsx))
- Borderless pill track (`rounded-full bg-segmented-track`) with sliding `bg-raised border-line shadow-segmented` pill indicator (`SegmentedControlIndicator`) and four density presets: `xs` (`24/20px`), `sm` (`28/24px`, default for composer toolbar), `md` (`32/28px`), `lg` (`38/32px`).

### Error Notices ([error-notice.tsx](../../web/shared/src/ui/error-notice.tsx))
- Neutral elevated card (`role="alert"`, `rounded-xl border-line bg-raised p-3`) with a small `text-danger` alert icon, normal `text-ink` headline, optional `description` / `actions`, and an optional collapsible `Details` disclosure (`@ui-sdk/solid/collapsible` showing monospace logs in `rounded-lg bg-sunken`). **Never fill large error banners with red backgrounds.**

### Conversation Surfaces ([conversation.tsx](../../web/workspace/src/views/conversation.tsx), [activity.tsx](../../web/workspace/src/views/activity.tsx))

Adapted from Cindy; the reasons are in [cindy-study.md](cindy-study.md).

- **Turn layout:** User messages are right-aligned `rounded-xl border-line bg-raised` bubbles, with attached files as `rounded-lg bg-sunken` chips above them. Everything the agent does between two user messages is one **turn**: a `size-7 rounded-full bg-accent-soft` agent mark in a fixed column, then the turn's blocks in a `gap-3` column. Agent prose has no bubble.
- **Work group (`WorkBlock`):** Tool calls and thoughts that run together collapse into a single header that hugs its text (`w-fit`, chevron *after* the label).
  - *Running:* spinner plus `Working… 12s` (a live ticker from the previous boundary). It previews the latest **5** steps on a `border-s border-line` guide rail, with "N earlier steps" above them. The header can be clicked only when there are more than 5.
  - *Done:* layers icon plus `Worked for 1m 12s`, collapsed by default. When the span is under 1 s (replayed history), it shows plain counts instead: `Read 1 file, visited 2 pages`.
  - *Rows:* `rounded-lg px-2 py-1 text-[13px]`, with a 16 px icon slot, a truncated label and a fixed `size-[18px]` chevron slot that gets a `bg-pressed` well on hover. A row expands only when it has details (diff, text output, screenshot). Thoughts are italic `ink-muted` and expand when longer than one line. Failed steps show a `text-danger` alert icon and "Skipped".
  - *Watch:* a live `fetch` (browser) step shows a secondary `Watch` pill that opens the Desktop tab (Flow 6).
- **Files from this reply (`Deliverables`):** Completed edits in a turn become one `rounded-xl border-line bg-raised p-1` card titled "File from this reply" or "N files from this reply". Each row has a `size-9 rounded-lg bg-accent-soft` type tag (`MD`, `CSV`, `PDF`…), the file name, and a kind with its location. The row opens the file in the right pane; a hover/focus ghost `Download` link sits at the end. After 3 rows comes "Show N more".
- **Reply actions:** A ghost `xs` Copy button (`Copy reply` → `Copied` for 1.5 s) sits under each finished turn. It is always visible on the last turn and appears on hover/focus for earlier ones.
- **Approvals (`session/request_permission`):** `rounded-xl border-line-strong bg-raised p-4`, with an `8px` `bg-accent-soft text-accent-ink` hand tile, "\<Agent\> would like to …", the hint "Nothing changes until you choose. You can also type below to say what to do instead.", a `DiffPreview`, and right-aligned pills (`Allow` primary, `Always allow in this task` secondary, `Don't allow` ghost). Once settled, it collapses to one 13 px row: *You allowed / You declined*, or after a reload *Allowed / Not allowed / No answer needed anymore*.
- **Errors:** `ErrorNotice` inside the turn. On the last turn it offers `Send again`, which resends the last user message.
- **Jump to latest:** When the reader scrolls more than 48 px up from the bottom, a secondary `sm` pill (`Jump to latest`, arrow-down) floats bottom-center over the scroller.

### Composer Stack ([conversation.tsx](../../web/workspace/src/views/conversation.tsx))

From top to bottom, all `max-w-3xl` and `gap-2`:

1. **Queued messages (`QueuePanel`):** `rounded-xl border-line bg-raised p-1`. The caption reads "Sends when \<Agent\> finishes", or "Not sent yet" after a Stop, when the first row offers `Send now`. Each row has an `xs` ghost remove button.
2. **Plan pill (`PlanPill`):** a `h-9 rounded-xl border-line bg-raised` collapsible showing `Step 2 of 4 · <current step>`, or `All 4 steps done`. It opens upward into the checklist and only appears while the turn runs.
3. **Composer card:** `rounded-xl border-line-strong bg-raised`, with neutral `focus-within:border-line-focus` and `data-dragging:border-accent`. The whole card is a `FileInputDropzone`, so files can be dropped, pasted, or picked with the ghost `+` (`Attach files`). Picked files upload to the workspace first and then show as removable chips. The toolbar runs: `+`, the ghost plug (`Skills and connectors`, see below), the approval-mode select, then on the right the "Memory N% full" warning (only at ≥70%), the model select, `Stop` (secondary) while running, and the round primary `Send`. With text typed while running, `Send` becomes `Queue message`. While an approval is pending, the placeholder is "Or tell \<Agent\> what to do instead…".

4. **Hand-back bar (`TakeoverBanner`):** only while the user holds the desktop. A `rounded-xl border-line bg-warning-soft` row: hand icon, "You're using the desktop" with "\<Agent\> can look but won't click or type until you hand it back.", and a secondary `Hand back`. It sits directly above the composer and never disables it.

**Skills and connectors menu (`ToolsMenu`):** a `w-80` popover opening upward from the plug. **Skills** rows (book icon, title from the ACP command name, description, "· From your admin" for admin skills) insert `/name ` into the draft. The composer then shows an accent-soft skill chip with `Don't use <Skill>` and the command's input hint. Sent messages show the same chip instead of the slash text. **Connectors** rows show a letter tile, name, a one-line hint, and exactly one trailing state: `✓ Connected`, `Connect`, `Signing in…`, `Ask admin` (with a lock icon after the name), or `✓ Asked`. The footer reads "Your admin chooses which apps your workspace can use. New connections apply to tasks you start next."

### Home (`Welcome`)

A centered `What should we work on?` heading sits about 18vh from the top, with the composer below it and then three suggestion rows. Each row is an `h-9 rounded-full` ghost pill with a 16 px icon and a truncated label, left-aligned under the composer. Clicking a suggestion **fills** the composer and focuses it; it never sends. Hovering previews the full prompt as the composer placeholder. A ghost `xs` "Show other ideas" button (shuffle icon) appears on hover/focus of the list.

### Tabs, Split Panes, Icons & Spinners ([tabs.tsx](../../web/shared/src/ui/tabs.tsx), [split.tsx](../../web/shared/src/ui/split.tsx), [icon.tsx](../../web/shared/src/ui/icon.tsx))
- **Underline `PaneTabs`:** Tab labels sit on a 1 px `border-b border-line` baseline (`gap-5`), with a `2px` `bg-ink` bottom indicator (`rounded-full`) under the selected tab. Wrap decorative tab icons in `<TabsTabIcon>` so they never pollute tab accessible names.
- **`keepMounted` panels:** Live panels (`desktop`, `terminal`) set `keepMounted: true` and style `TabsPanel` with `hidden ... data-selected:flex` so inactive panels stay hidden in Tailwind v4 without losing WebSocket/iframe state.
- **Icons & compositor-only `Spinner`:** `Icon` uses crisp `1.5` stroke weight; `Spinner` applies `animate-spin` to an HTML wrapper `<span>` around a static `<svg>` with `motion-reduce:animate-none`.

### Prototype Stub Marking ([stub.ts](../../web/shared/src/stub.ts), [stub-notice.tsx](../../web/shared/src/ui/stub-notice.tsx))
- Every non-live backend seam in a prototype MUST be wrapped in `stubbed({ id, label, replaceWith }, impl)` in code (never in comments, which are banned).
- `App` surfaces `stubsOf(loftd)` via `<StubNotice>` until zero stubbed seams remain.

---

## 5. Layout Principles

```text
+------------------+----------------------------------+------------------------------+
| Tasks            | Conversation                     | Right Pane (on demand)       |
| w-64 (256px)     | flex-1, centered max-w-3xl       | Resizable, closed on start   |
| bg-sunken        | bg-surface                       | bg-surface                   |
|                  |                                  | Desktop   Files   Terminal X |
| ✎ New task   [v] | Header (h-12): Title · Agent     | ---------------------------- |
| ⌕ Search tasks   |                                  |                              |
| Needs you  (●)   | Turns / Welcome canvas           |                              |
| Working    (◌)   |                                  |                              |
| Recent     (●)   | Queue · Plan pill                |                              |
| ---------------- | -------------------------------- |                              |
| Workspace  (pop) | Composer (max-w-3xl, flat 12px)  |                              |
+------------------+----------------------------------+------------------------------+
```

- **Task rail:** `New task` and `Search tasks` are 32 px rows, not buttons. Tasks fall into three automatic sections ordered by who acts next: **Needs you** (pending approval, or a last turn that ended in an error; amber dot), **Working** (accent spinner), and **Recent** (green dot for a result finished while you were elsewhere, otherwise no mark). Each row has a 16 px status slot, a 13 px title (medium weight when active or unread), an optional agent line for non-default agents, and a tabular relative time.
- **Silent footer:** The footer reads `Workspace` and only shows a pulsing amber dot plus "Starting workspace…" while not ready. Status, browser and storage live in its popover.
- **Right pane:** Closed on start and on blank tasks. It opens from the header toggle, a deliverable, a `Watch` pill, or a file row, and remembers the tab. It stays mounted while closed (size 0, `inert`), so the desktop and terminal keep their connection. Tabs are fixed (Desktop · Files · Terminal), with no user-added panels.
- **Center tabs (`MainTabs`):** The header is a tab strip: the task (chat icon, title) first, then each opened file (type tag, name, close `×` on hover or when selected; `Delete` or middle-click also closes). Opening a deliverable or a file row adds or selects its tab; closing selects the neighbour, then the task. Tabs are kept per task. A file tab's toolbar shows `Your files / <path>`, `Show in files` and `Download`. HTML loads in `<iframe sandbox="allow-scripts">` from the file URL, never `srcdoc`, with a footer saying it runs in a sandbox. Unsupported types say so and offer Download.

### Border Radius Scale

Every styled frame resolves strictly to one of these four governed tiers (with `rounded` 4 px reserved for keycaps and `rounded-md` 6 px limited to Markdown inline code spans where used):

| Token | Value | Governed Elements |
| --- | --- | --- |
| `rounded-full` | `9999px` | All interactive control frames: `Button`, `IconButton`, `FileInputTrigger`, pill `ActionMenu` triggers, `Segmented` track & indicator, `ChoiceSelect` trigger, `Badge`, `StatusDot`, `StubNotice` trigger, home suggestion rows, `Watch` pill, agent mark, active underline tab bar |
| `rounded-xl` | `12px` | Content containers & floating surfaces: `Composer`, `PermissionCard`, `PlanPill`, `QueuePanel`, `Deliverables`, `ErrorNotice`, `DiffPreview`, `SelectContent`, `MenuContent`, `PopoverContent`, `TooltipContent`, user message bubbles |
| `rounded-lg` | `8px` | Inner rows & nested blocks inside containers: sidebar `TaskRow`, nav rows, work-group activity rows and chevron well, file rows, attachment chips, `SelectItem`, `MenuItem`, `Disclosure` trigger, file/deliverable type tags, brand tile, `StubNotice` list rows, code/terminal output `<pre>`, terminal chip |
| `rounded` | `4px` | Keyboard shortcut keycaps only |

Do NOT use `rounded-2xl` on UI frames or invent intermediate arbitrary radii.

### Depth and Overlays
- **Shadowless base UI:** In-page cards and structural containers rely on tonal steps and `1px` hairline borders—zero card drop shadows.
- **Strictly two scoped shadows:** `--shadow-pop` for `@ui-sdk/solid` top-layer overlays (`MenuContent`, `SelectContent`, `PopoverContent`, `TooltipContent`) and `--shadow-segmented` for the active `SegmentedControlIndicator` pill.
- Keep `@layer ui-sdk;` declared above `@import "tailwindcss";` at the top of [theme.css](../../web/shared/src/theme/theme.css).

---

## 6. Interaction, Focus, Keyboard & Motion

- **Composer submit & IME:** `Enter` sends; `Shift+Enter` inserts a newline; always ignore `Enter` while `event.isComposing` is true.
- **Never block typing:** Sending while a turn runs queues the message, and it dispatches automatically when the turn ends normally. After `Stop`, queued messages stay unsent with `Send now`. Sending while an approval is pending declines it with the agent's `reject_once` option and puts the message at the front of the queue.
- **Replay:** A tab applies `update`/`permission`/`turn` only for tasks it has attached to. When a turn ends, any approval still open is closed from its tool call's final status. "New result" dots come from a `sessions` busy→idle change on a task that isn't open.
- **Popups & dismissal:** `Escape` closes popups/menus and restores focus to the trigger.
- **In-flight feedback cadence:**
  - `0–100 ms`: no spinner.
  - `100 ms–1 s`: disabled/pending state.
  - `1–3 s`: spinner or state swap.
  - `3 s+`: `Working… Ns` ticker and latest-5 step preview in `WorkBlock`, plus `PlanPill`.
- **Right pane motion:** Opening or closing from a control slides the pane's `flex-basis` over `--motion-base` with `--motion-ease-move`. Only an explicit toggle animates: dragging, task switches and restores change instantly.
- **Admin-controlled things:** Say who decides ("Not turned on for your workspace"), offer one `Ask admin` action, then show `Asked`. Never show a raw status code or a workaround.
- **Reduced motion:** Every `animate-spin` and `animate-pulse` element MUST include `motion-reduce:animate-none`; button press-inset (`::before`) and segmented/disclosure transitions disable motion cleanly under `prefers-reduced-motion: reduce`.
- **Agent-ready controls:** Every interactive control MUST use a `@ui-sdk/solid` primitive with a unique, descriptive accessible name verified by `createAgent().snapshot()` (no colliding substring labels across sibling row actions).
- **Reactive discipline:** Never write raw `createEffect`, `onMount`, or `onCleanup` in app code (`loftbox-guard/no-raw-effect`—use [effects.ts](../../web/shared/src/effects.ts)); never read `<Show>` accessors outside JSX tracking scopes.

---

## 7. Voice & Microcopy

### Terminology

| Internal / Technical Term | User-Facing Copy |
| --- | --- |
| ACP session / thread | **Task** (never "chat" in UI copy) |
| Tool `edit` diff summary | **File from this reply** / **Saved to your files** |
| Tool-call run / `agent_thought_chunk` | **Working… 12s** → **Worked for 42s**, or plain counts (*Read 1 file, visited 2 pages*) |
| `plan` update | **Step 2 of 4 · \<step\>** |
| Prompt sent during a running turn | **Queued** — *Sends when \<Agent\> finishes* |
| `usage_update` context fill | Hidden until ≥70%: **Memory 82% full** |
| Xvnc / noVNC / Cua | **Browser** / **Desktop** |
| `session/request_permission` | **Approval needed** (*"\<Agent\> would like to…"*) |
| `human_has_control` | **You're in control. \<Agent\> can look but won't click or type.** |
| Gateway `429 loftbox_budget` | **Spending limit reached — resumes at \<time\>** |
| ACP `available_commands` / slash command | **Skill** (*Weekly update*, "· From your admin") |
| Remote MCP server / OAuth | **Connector** — **Connect** / **Signing in…** / **Connected** |
| Tenant policy denies a connector or hosted tool | **Not turned on for your workspace** — **Ask admin** → **Asked** |
| HTML file in a sandboxed iframe | **Shown in a sandbox: the page can't reach your workspace or sign-ins.** |

### Copy Rules
1. **Concise & direct:** Drop filler (*"please"*, *"simply"*, *"just"*, *"click here to"*).
2. **Honest state verbs:** Use progressive language while running (*"Reading…"*, *"Saving…"*); reserve completion verbs (*"Saved"*, *"Allowed"*, *"Deleted"*) for confirmed outcomes.
3. **Evidence-based errors:** State what failed, its scope, and the real next action. **Never append `"Please try again."` by default.**

---

## 8. Governance & Delivery Gate

### Four Truths

| Truth | Canonical Source | Enforces |
| --- | --- | --- |
| **Rules** | This document + [PRINCIPLES.md](../product-rules/PRINCIPLES.md) + [userflows.md](../product-rules/userflows.md) | Interaction, layout, copy, and product boundaries |
| **Token Values** | [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css) | Single Light/Dark OKLCH value source |
| **Inventory** | [loftbox-design-system.md](loftbox-design-system.md) | Surfaces, shared UI primitives, and decisions |
| **Visual** | Real Chromium Light & Dark screenshots | Contrast, layout, focus, and zero console warnings |

### Required Gates Before Merging UI Work
1. **Static & boundary lint:** `node lint/oxlint/run.mjs .` and `pnpm --dir lint/oxlint test` pass with zero findings and `lint/exemptions.json` budget `0`.
2. **Vite dependency rule:** Every app `vite.config.ts` keeps `optimizeDeps: { exclude: ["@ui-sdk/core"] }`.
3. **Typecheck & tests:** `tsc --noEmit` and `vitest run` pass with `Reflect.set(globalThis, "__UI_SDK_STRICT__", true)` enabled, plus a `createAgent()` snapshot & action test covering all controls.
4. **Real browser check:** Verify Light and Dark modes visually and confirm zero console errors or Solid reactivity warnings.
5. **No prose-only fixes:** Any recurring UI bug becomes a `loftbox-guard` rule, test assertion, or shared primitive fix.
