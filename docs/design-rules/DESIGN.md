# Loftbox Design System

The visual, layout, component, microcopy, and interaction specification for Loftbox web apps (`web/*`), as it currently stands. The task-by-task route into these documents lives in [README.md](README.md).

---

## 1. Visual Theme & Atmosphere

Loftbox pairs a **crisp, cool-neutral workspace palette** with **flat, structured component craft** designed for sustained general knowledge work—reading reports, reviewing tables, browsing alongside an agent—rather than developer IDE density.

- **Chrome recedes, work leads:** Neutral surfaces, 1 px hairlines, and flat cards frame the conversation, deliverable previews, and live browser without competing gradients or heavy drop shadows.
- **Color means state or primary intent:** Reserve cobalt accent and semantic hues strictly for primary actions, active selections, `caret-accent`, approvals, warnings, and compact status indicators. Idle UI and error banners stay on neutral surfaces.
- **Calm defaults, progressive disclosure:** Empty tasks stay focused; secondary metadata (VM stats, token cost, tool logs, technical error details) sits behind disclosures, popovers, and on-demand tabs.

---

## 2. Color Roles & Layer System

Canonical numeric definitions live in [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css) using one unified cool-neutral OKLCH family (hue `255` in Light mode, hue `260` in Dark mode) with cobalt `accent` (hue `262`). **Never hardcode hex, `rgb()`, `oklch()`, Tailwind palette utilities (`slate-*`, `blue-*`), or arbitrary color values in app or component code** (`loftbox-guard/no-raw-colors`).

### Three-Tier Layer Rule

| Tier | Token | Role |
| --- | --- | --- |
| **Base / Chrome** | `canvas`, `sunken` | App background (`canvas`), sidebar, recessed code/terminal/diff fills, attachment chips (`sunken`) |
| **Reading Surface** | `surface` | Main workspace reading column and side-pane reading surface |
| **Elevated / Interactive** | `raised`, `chip`, `hover`, `pressed`, `segmented-track` | Composer, user message bubbles, flat cards, approval panel, `ErrorNotice`, secondary buttons, active segmented pill, popups (`raised`); default pills/badges (`chip`); swap-color interaction states (`hover`, `pressed`); borderless segmented track (`segmented-track`) |
| **Hairline Border** | `line`, `line-strong`, `line-focus` | 1 px structural dividers (`line`, kept to one hairline and exempt from the 3:1 target), interactive control/card outlines (`line-strong`, ≥ 3:1 against every layer in both modes), and neutral composer focus outline (`line-focus`, one visible step stronger than `line-strong`) |

- **Flat structure, hairline cards:** Structural regions (sidebar, conversation, right pane) and in-page cards (`Composer`, `Deliverables`, `PlanPill`, `QueuePanel`, `PermissionCard`, `ErrorNotice`, `DiffPreview`) use tonal contrast and 1 px hairlines with zero card drop shadows. Elevation shadows are strictly scoped to `--shadow-pop` (floating top-layer menus/selects/popovers/tooltips) and `--shadow-segmented` (active segmented-control pill).
- **Light / Dark parity:** Both modes are defined together in [theme.css](../../web/shared/src/theme/theme.css) (`@theme` for light, `@media (prefers-color-scheme: dark)` for dark). Every UI change must be visually checked in **both** modes.
- **Contrast targets:** Body and UI text MUST meet >= 4.5:1 against its rendered background; control borders, focus rings, icons, and state fills MUST meet >= 3:1. Both are measured from the token values in [theme.css](../../web/shared/src/theme/theme.css), in both modes, by [web/workspace/test/theme.test.ts](../../web/workspace/test/theme.test.ts), which pins the control-edge pairs (`line-strong`, `line-focus` × `canvas`, `surface`, `sunken`, `raised`, `chip`, `hover`, `pressed`).

---

## 3. Typography & Scale

| Role | Token / Classes | Use |
| --- | --- | --- |
| **Sans** | `--font-sans` | All UI copy, headings, labels, and prose |
| **Mono** | `--font-mono` | Terminal, file paths, code spans, diffs, error details |
| **Welcome display** | `text-2xl font-medium tracking-tight text-ink` | Blank-task greeting heading only (500 weight) |
| **Section / Dialog title** | `text-base font-semibold` or `text-sm font-semibold` | Popover titles, Markdown `h2`–`h4` |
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
- **Variants:** `primary` (one obvious affirmative action per group, e.g., *Send*, *Allow*, *Hand back*, *Connect*), `secondary` (*New chat*, *Take control*, *Upload files*, *Always allow*, suggestion pills), `subtle` (chip-filled neutral pill via `--color-chip`), `ghost` (quiet back-out actions like *Don't allow*, *Close*, *Details*, *Download*), `danger` (irreversible destructive confirmation only—never Cancel).
- **Stationary hitbox & swap-color states:** `.ui-button-frame::before` renders the border/background layer behind labels, insetting `1px` on `:active` for enabled buttons (disabled under `prefers-reduced-motion: reduce`) while the hitbox itself stays stationary. Hover and pressed always swap semantic color tokens (`hover`, `pressed`, `accent-hover`, `accent-pressed`, `danger-hover`, `danger-pressed`)—never `opacity` hover. Disabled controls show `cursor-default` (ordinary arrow) and ignore hover/press.
- **Disabled tooltip rule:** Any `IconButton` wrapped in `Tooltip` MUST use `aria-disabled` + guarded `onClick` instead of native `disabled` so keyboard users can reach the button and read its tooltip (`__UI_SDK_STRICT__` enforces this). Its `TooltipContent` uses `.ui-tooltip-motion` (fade plus `scale(0.96)` over `--motion-instant`, from `var(--transform-origin)`), so a hint lands and leaves without a jump.

### Badges ([badge.tsx](../../web/shared/src/ui/badge.tsx))
- Non-interactive pill labels (`rounded-full select-none`) in sizes `xs` (`10px`), `sm` (`11px`, default), and `md` (`12px`).
- Tones: `neutral` (`bg-chip text-ink-muted`), `outline` (`border border-line text-ink-muted` trading 1 px padding so height matches filled badges), `accent`, `success`, `warning`, `danger`. Never build clickable buttons out of `Badge`.

### Segmented Controls ([segmented.tsx](../../web/shared/src/ui/segmented.tsx))
- Borderless pill track (`rounded-full bg-segmented-track`) with sliding `bg-raised border-line shadow-segmented` pill indicator (`SegmentedControlIndicator`) and four density presets: `xs` (`24/20px`), `sm` (`28/24px`, default for composer toolbar), `md` (`32/28px`), `lg` (`38/32px`). The indicator transitions only `left`, `top`, `width` and `height`, and disables that transition under `prefers-reduced-motion`.

### Selects ([select.tsx](../../web/shared/src/ui/select.tsx))
- `ChoiceSelect` renders its `label` as a `sr-only` `SelectLabel`, so the trigger's `aria-labelledby` points at a real element. Never name the trigger with `aria-label` alone.
- The trigger is `group/select`, and its chevron turns `rotate-180` on the trigger's own `data-open` over `--motion-fast` (`motion-reduce:transition-none`), so the list's state reads before the panel arrives. The panel is `.ui-popover-motion`: it scales from `var(--transform-origin)` and leans in 4 px against the side it opened on, over `--motion-fast` with `--motion-ease-spring`. `ActionMenu`'s panel is the same surface.
- A row keeps the shared `:focus-visible` ring rather than `outline-none`, and pairs secondary copy with `text-ink-muted`: a highlighted row sits on `hover`, where `ink-subtle` falls to 4.27:1. That holds for every row that fills with `hover` — `ActionMenu` rows ([menu.tsx](../../web/shared/src/ui/menu.tsx)), rail task rows, skill rows and delivered-file rows — and [theme.test.ts](../../web/workspace/test/theme.test.ts) pins the pair. `MenuItem` and `SelectItem` rows sit on the 4 px grid (`gap-2 px-2 py-1`), never `px-2.5 py-1.5`.

### Empty States ([empty-state.tsx](../../web/shared/src/ui/empty-state.tsx))
- One centred icon tile, an `h2` title, and a muted one-liner. The title is a heading, so an empty pane or a placeholder page has somewhere to land in the document outline; never a styled `div`, and never an empty `<ul>`.

### Error Notices ([error-notice.tsx](../../web/shared/src/ui/error-notice.tsx))
- Neutral elevated card (`role="alert"`, `rounded-xl border-line bg-raised p-3`) with a small `text-danger` alert icon, normal `text-ink` headline, optional `description` / `actions`, and an optional collapsible `Details` disclosure (`@ui-sdk/solid/collapsible` showing monospace logs in `rounded-lg bg-sunken`). The panel expands through `.ui-collapsible-panel`, so its measured height and opacity move together and stop under reduced motion; the card itself arrives with `.ui-enter`, a 4 px rise and fade. A file that will not open and a dropped terminal are this notice, not an empty state or a bare line. **Never fill large error banners with red backgrounds.**

### Conversation Surfaces ([conversation.tsx](../../web/workspace/src/views/conversation.tsx), [activity.tsx](../../web/workspace/src/views/activity.tsx))

The conversation patterns below keep a long run readable: the work collapses, the result stays, and every state has one quiet place. Reasons and rejected alternatives live with the study pages in this folder.

- **Turn layout:** User messages are right-aligned `rounded-xl border-line bg-raised` bubbles, with attached files as `rounded-lg bg-sunken` chips above them. Everything the agent does between two user messages is one **turn**: a `size-7 rounded-full bg-accent-soft` agent mark in a fixed column, then the turn's blocks in a `gap-3` column. Agent prose has no bubble.
- **Work group (`WorkBlock`):** Tool calls and thoughts that run together collapse into a single header that hugs its text (`w-fit`, chevron *after* the label).
  - *Running:* spinner plus `Working… 12s` (a live ticker from the previous boundary), or `Waiting for you… 12s` while a card or approval holds the turn. It previews the latest **5** steps on a `border-s border-line` guide rail, with "N earlier steps" above them. Failed steps stay pinned in that preview even when they fall outside the last five, so a failure never scrolls out of sight. The header can be clicked only when there is more to show.
  - *Done:* layers icon plus `Worked for 1m 12s`, collapsed by default. When the span is under 1 s (replayed history), it shows plain counts instead: `Read 1 file, visited 2 pages`.
  - *Rows:* `rounded-lg px-2 py-1 text-[13px]`, with a 16 px icon slot, a truncated label and a fixed `size-[18px]` chevron slot that gets a `bg-pressed` well on hover. A row expands only when it has details (diff, text output, screenshot, or the `command` a shell step ran, shown above its output in the same `rounded-lg bg-sunken` monospace block the approval card uses). Thoughts are italic `ink-muted` and expand when longer than one line. A failed step keeps its `text-danger` alert icon and the word `Failed` next to the label, and its details stay available after the turn ends.
  - *Watch:* a live `fetch` (browser) or `execute` (desktop) step shows a secondary `Watch` pill that opens the Desktop tab (Flow 6).
- **Files from this reply (`Deliverables`):** Completed edits and moves in a turn become one `rounded-xl border-line bg-raised p-1` card titled "File from this reply" or "N files from this reply", an `h2` under the turn. Each row has a `size-9 rounded-lg bg-accent-soft` type tag (`MD`, `CSV`, `PDF`…), the file name, and a kind with its location. The row opens the file in the right pane; a hover/focus ghost `Download` link sits at the end. After 3 rows comes "Show N more". The card is honest about its own gaps: a command ran (`execute`) or a write declared no path, so some files may have changed that `changedInReply` (`web/workspace/src/state/workspace.ts`) cannot attribute — one muted line says "Some files changed in this reply may not be listed here.", and if nothing at all could be attributed the card is titled "Changed in this reply" rather than claiming a file. A turn with no changed file and no such gap renders no card.
- **Reply actions:** A ghost `xs` Copy button (`Copy reply` → `Copied` for 1.5 s) sits under each finished turn. It is always visible on the last turn and appears on hover/focus for earlier ones.
- **Approvals (`session/request_permission`):** `rounded-xl border-line-strong bg-raised p-4`, with an `8px` `bg-accent-soft text-accent-ink` hand tile, "\<Agent\> would like to …", the hint "Nothing changes until you choose. You can also type below to say what to do instead.", the scope row `Your files / <path>` in a `rounded-lg border-line bg-sunken` chip, a `DiffPreview`, and right-aligned pills (`Allow` primary, `Always allow in this task` secondary, `Don't allow` ghost). A shell step whose `rawInput` carries a `command` names the command before the user decides: the headline reads "\<Agent\> would like to run a command" and the exact command sits under it as wrapped monospace in a `rounded-lg border-line bg-sunken` block, the same surface as terminal output; a call without a command keeps its own title. The decision must be possible from the card alone, so there is no "technical details" toggle and the hint and pills always show. More than three options collapse the extras into a `More` menu so a row never wraps; the menu keeps the agent's own words except the generic `Always allow` / `Always deny`, which read `Always allow in this task` / `Always deny in this task` so the scope is explicit. Any pill folds the card on `Escape`, leaving one 44 px "Approval needed · Show" row. Once settled, it collapses to one 13 px row: *You allowed / You declined*, or after a reload *Allowed / Not allowed / No answer needed anymore*. A declined card explains the consequence: "You declined: <action> — <Agent> will try another way or ask you.", where <action> is plain English ("run a command", "read a file", "save a file"), never a raw tool kind.
- **Structured questions (`QuestionCard`):** a clarifying question is a `rounded-xl border-line bg-raised` card with a `Badge` header (`Company`), a `1 / 2` step counter when there is more than one question, and numbered choice rows in a `rounded-xl border-line p-1` well. The choices are one `@ui-sdk/solid/radio` `RadioGroup`: the list is a single tab stop, arrow keys move the choice, and the chosen row is `data-checked:bg-hover` rather than an `aria-pressed` button. A `Suggested` badge marks the recommended option, and a pinned "Type something else…" row turns into one inline text field. `1`–`9` picks an option too, `Skip` advances, `Minimize` folds the card to a 44 px row without losing answers, and `Send answer` dispatches the composed answer as a normal prompt. The settled card is a `Q` / `✓` recap of every question and the chosen answer.
- **Sign-in (`SignInCardBody`, [sign-in.tsx](../../web/workspace/src/views/sign-in.tsx)):** one section row per agent on the user's own account in **Settings → Agent accounts** (hairline-separated, no `bg-raised` frame around a frame; the rail and settings are in [workspace-pane-and-extensions.md](workspace-pane-and-extensions.md#navigation-and-settings-2026-11-28)). The label and its state sit on the left with one line of context (`<Agent> uses your own account, not your workspace's.`), and the methods are `sm` pills on the right (first primary, the rest secondary), below the label at small widths. A terminal method opens a `rounded-lg bg-sunken` monospace terminal across the row's full width, with clickable links and one input line; while it runs the row is that heading, the context line and the terminal, with no second title, repeated agent name, badge or lock tile. A device-code method shows what the provider shows: numbered steps, the URL as monospace text with **Copy**, the code in large tabular type with **Copy**, and one primary **Open link** action that opens the URL in a new tab, plus a ghost **Cancel**. **Copy** says **Copied** for two seconds, then returns, and does nothing when the clipboard is unavailable. After the answer it says "Finish signing in on \<host\>. This page continues by itself." A method that is neither is one button. A failure is an `ErrorNotice` in the row, and the pills come back. A browser without the vault key shows one muted line, "This browser doesn't have your \<Agent\> sign-in.", and **Sign in again**, which asks before it resets. A task whose agent needs signing in shows one line above the conversation instead: **Sign in to \<Agent\> to continue**, with a **Sign in** action that opens Settings.
- **Quotes (`QuoteChip`, `Cite in composer`):** selecting text in a reply or a preview surfaces a `Cite in composer` pill over the scroller. The excerpt becomes a removable quote chip above the composer and travels as a Markdown blockquote with `— source: <path>`; the sent message renders the same quotes above its text.
- **Workspace scope (`ScopePopover`):** the composer's quiet `Your workspace only` pill opens a `w-80` popover explaining that work stays inside workspace files, that tasks share those files, and that tools are reached in order: connected apps, then the browser inside the desktop, then the desktop itself.
- **Errors and recovery:** `ErrorNotice` inside the turn. When prose already arrived before the failure, "This reply stopped early" sits above the notice. On the last turn the notice offers `Continue task` when the turn did work worth resuming (it sends "Continue from where you stopped without repeating completed steps."), and `Send again` otherwise.
- **Jump to latest:** When the reader scrolls more than 48 px up from the bottom, a secondary `sm` pill (`Jump to latest`, arrow-down) floats bottom-center over the scroller.

### Composer Stack ([conversation.tsx](../../web/workspace/src/views/conversation.tsx))

From top to bottom, all `max-w-3xl` and `gap-2`:

1. **Queued messages (`QueuePanel`):** `rounded-xl border-line bg-raised p-1`. The caption reads "Sends when \<Agent\> finishes", or "Not sent yet" after a Stop, when the first row offers `Send now`. Each row has an `xs` ghost remove button.
2. **Plan pill (`PlanPill`):** a `h-9 rounded-xl border-line bg-raised` collapsible showing `Step 2 of 4 · <current step>`, or `All 4 steps done`. It opens upward into the checklist. While the turn runs it is the live progress row; when the turn ends (finished, cancelled or failed) with steps still pending it stays in place marked `Ended` — the step text and the checklist stay readable, and the live hover fill and the pulsing step dot go, because a plan must not keep inviting action nobody can take. A new plan from the agent clears the ended state.
3. **Composer card:** `rounded-xl border-line-strong bg-raised`, with neutral `focus-within:border-line-focus` and `data-dragging:border-accent`. The whole card is a `FileInputDropzone`, so files can be dropped, pasted, or picked with the ghost `+` (`Attach files`). Picked files upload to the workspace first and then show as removable chips; while an upload is still running, send waits for it instead of dropping the attachment. The draft (text, attachments and quotes) is kept per task in `localStorage`, so a reload, a task switch or a closed tab returns exactly what was typed. The toolbar runs: `+`, the ghost book (`Skills`, see below), the approval-mode select, then on the right the "Memory N% full" warning (only at ≥70%), the model select, `Stop` (secondary) while running, and the round primary `Send`. With text typed while running, `Send` becomes `Queue message`. While an approval is pending, the placeholder is "Or tell \<Agent\> what to do instead…". The row never wraps: the approval-mode and model selects truncate their labels (`min-w-0`, `truncate`) instead of taking a second line, the icon-only controls (`+`, Skills, `Stop`, `Send`) keep their names in accessible labels and tooltips, and `Send` or `Stop` is always on the row.

4. **Hand-back bar (`TakeoverBanner`):** only while *this tab's* viewer holds the desktop lock. A `rounded-xl border-line bg-warning-soft` row: hand icon, "You're using the desktop" with "\<Agent\> can look but won't click or type until you hand it back.", and a secondary `Hand back`. It sits directly above the composer and never disables it. The pane's own header carries the same state (see the right pane below), from the viewer's report, never from `/status`'s lock, which any tab may hold.

**Skills menu (`ToolsMenu`):** a `w-80` popover opening upward from the book icon. **Skills** rows (book icon, title from the ACP command name, description, "· From your admin" for admin skills) insert `/name ` into the draft. An agent that offers no skills gets an empty state in the same voice: **No skills yet.** and one muted line saying the agent provides them, never a titled popover with no rows. The composer then shows an accent-soft skill chip with `Don't use <Skill>` and the command's input hint. Sent messages show the same chip instead of the slash text.

### Home (`Welcome`)

A centered `What should we work on?` heading sits about 18vh from the top, with the composer below it and then three suggestion rows. Each row is an `h-9 rounded-full` ghost pill with a 16 px icon and a truncated label, left-aligned under the composer. Clicking a suggestion **fills** the composer and focuses it; it never sends. Hovering previews the full prompt as the composer placeholder. A ghost `xs` "Show other ideas" button (shuffle icon) appears on hover/focus of the list.

### Tabs, Split Panes, Icons & Spinners ([tabs.tsx](../../web/shared/src/ui/tabs.tsx), [split.tsx](../../web/shared/src/ui/split.tsx), [icon.tsx](../../web/shared/src/ui/icon.tsx))
- **Underline `PaneTabs`:** Tab labels sit on a 1 px `border-b border-line` baseline (`gap-5`), above one sliding `2px` `bg-ink` `rounded-full` indicator (`SlidingTabIndicator`, styled by `.ui-tab-indicator`) that follows the selected tab on `left` and `width` over `--motion-base` with `--motion-ease-spring`. The first placement does not animate (`data-activation-direction="none"`), and `motion-reduce:transition-none` stops the slide. `underlineTabClass` and `SlidingTabIndicator` are exported from [tabs.tsx](../../web/shared/src/ui/tabs.tsx) and `MainTabs` uses the same pair, so the app keeps no second underline. The tab list is `relative` and is never itself the scroller: `MainTabs` scrolls a wrapper around it, because the measured `--active-tab-*` offsets are only true while the list's own `scrollLeft` is zero. Wrap decorative tab icons in `<TabsTabIcon>` so they never pollute tab accessible names.
- **`keepMounted` panels:** Live panels (`desktop`, `terminal`) set `keepMounted: true` and style `TabsPanel` with `hidden ... data-selected:flex` so inactive panels stay hidden in Tailwind v4 without losing WebSocket/iframe state.
- **Icons & compositor-only `Spinner`:** `Icon` uses crisp `1.5` stroke weight; `Spinner` applies `animate-spin` to an HTML wrapper `<span>` around a static `<svg>` with `motion-reduce:animate-none`.

### Prototype Seams
- A backend that is not built gets no interface. Nothing in an app marks a seam as stubbed or prototype: what ships is what runs, and a surface whose backend is missing waits for the backend.

---

## 5. Layout Principles

```text
+------------------+----------------------------------+------------------------------+
| Tasks            | Conversation                     | Right Pane (on demand)       |
| w-64 (256px)     | flex-1, centered max-w-3xl       | Resizable, closed on start   |
| bg-sunken        | bg-surface                       | bg-surface                   |
|                  |                                  | Desktop   Files   Terminal X |
| ✎ New task   [v] | Header (h-12): Task · file · View | ---------------------------- |
| ⌕ Search tasks   |                                  |                              |
| Needs you  (●)   | Turns / Welcome canvas           |                              |
| Working    (◌)   |                                  |                              |
| Recent     (●)   | Queue · Plan pill                |                              |
| Settled (N)      |                                  |                              |
| ---------------- | -------------------------------- |                              |
| Workspace · ⚙    | Composer (max-w-3xl, flat 12px)  |                              |
+------------------+----------------------------------+------------------------------+
```

- **Task rail:** `New task` and `Search tasks` are 32 px rows, not buttons. Tasks fall into four automatic sections ordered by who acts next: **Needs you** (approval, a pending question or desktop handoff, or a last turn that ended in an error), **Working**, **Recent** (unread results and idle tasks) and a collapsed **Settled (N)**. Each row has a 16 px status slot ranked by one status per task: approval and waiting-user amber dot, unknown grey dot with a question mark, failed red dot, working accent spinner, unread green dot, then idle and settled with no mark. Unknown means the connection dropped mid-turn and no turn frame arrived, so nothing is known about the outcome. A row shows a 13 px title (medium weight when active or unread), then one secondary line: the reason it needs you ("Approval needed", "Waiting for your answer", "Your turn on the desktop", "Couldn't finish", "Lost the workspace connection mid-turn", a limit wait such as "Weekly limit reached · resets Monday 09:00"), a live `Working · 12s` ticker, or the agent label for a non-default agent. The tabular relative time gives way to a ghost `more` menu on hover, focus and touch, offering `Settle task` (never for running work) or `Move back to Recent`. Settling only files the task: it never cancels a turn, it stays searchable, and any new activity, approval or error un-settles it automatically.
- **Approvals rank before the task is opened:** the session summary from `sessions.list` carries the pending request and its tool title, so a reload shows a task that is waiting on an approval under **Needs you** with an amber dot and "Approval needed" before it is opened, never under Working. The card itself still arrives with the replayed log on attach, and the ranking clears when the request is answered, the turn ends, or the connection drops, where the unknown-outcome line takes over. A reload returns you to the task you were on: the stored task (and an open center view) reopens once `sessions` arrives, without raising a new-result dot on it, un-settling it or sending a prompt, and falls back to `New task` when the stored task is gone or belongs to another agent. The restore moves no focus of its own.
- **Needs you fold:** approvals sort first and are never folded. The section shows five rows, keeps the active task visible, and folds the rest behind a ghost `xs` "Show N more" / "Show fewer" toggle.
- **Rail destinations:** there are none today. Settings opens from the footer gear, and any future destination is one 32 px row here, never a submenu: a 16 px `text-ink-subtle` icon, a 13 px label, the active row `bg-hover text-ink`, and rows before the footer in tab order. Skills stay in the composer menu, because picking one writes `/name ` into the draft.
- **Center views:** a destination opens in the center pane like a task, with a non-file tab (`Settings`) after the file tabs and not remembered per task. The rail stays visible and the previously active task stays selected behind it. Opening moves focus to the view's heading, which keeps the shared `:focus-visible` ring; `Escape`, the task tab or a file tab closes it, and `Escape` hands focus back to the control that opened it. Nothing here is URL-routed, because tasks are not URL-routed either.
- **One `h1` per view, and the view is named:** the header is a tab strip, so its task title is a tab label and never a heading. A task view is named by its tab; a non-task view owns its `h1` — `Welcome` ("What should we work on?") and `Settings` each own the single `h1` of the view they fill, and an open task has no `h1`. The centre pane is the `main` landmark, `aria-labelledby` the active tab, so it is named for a screen reader whichever tab is showing and renamed when the tab changes; the tab strip stays the only visible title. Every other heading is an `h2` under it, and Markdown keeps the depth the document wrote (`#` → `h2`, `##` → `h3`, `###` → `h4`) instead of flattening every level to one tag.
- **Agent accounts:** the footer's gear opens **Settings**, whose first section is **Agent accounts**. One card per agent on `user` sign-in shows its label, its state (Not signed in · Signing in… · Signed in), the account explanation, and its own methods; a terminal method expands the sign-in terminal, a device-code method shows the provider's link and code, and a browser without the vault key offers **Sign in again** with its confirmation. One muted line says gateway agents use the workspace's key and are not listed. A task whose agent needs sign-in shows one line above the conversation, **Sign in to \<Agent\> to continue**, whose **Sign in** action opens Settings with that agent in view.
- **Silent footer:** The footer keeps a fixed `h-10` footprint: the workspace popover plus a `Settings` icon button beside it. It reads `Workspace`, "Starting workspace…", "Reconnecting…" or "Offline", using a 400 ms reveal and hold so none of those states flash. Its popover holds status, the desktop's browser and storage, says "Your work runs in your workspace — you can close this tab and it keeps going." and "Files and the desktop stay here between visits.", and offers `Reconnect` while offline.
- **Connection banner:** A dropped connection shows one calm neutral `role="status"` bar at the top of the conversation: "Reconnecting to your workspace… Your draft is safe.", or "You're offline. Your draft is safe and work will resume once you're back." with an `xs` `Reconnect` button. It appears only after the delay, and a resync replays `sessions.list` and the active `session.attach`.
- **Responsive widths:** One width class picks both pane presentations. Below 640 px (`compact`) and below 1024 px (`medium`) the rail becomes a `Show tasks` drawer and the right pane becomes a `w-[min(92vw,28rem)]` sheet, each over a `bg-scrim` backdrop. Both are `@ui-sdk/solid` `Dialog` parts: the page is inert while one is open, Tab wraps inside it, `Escape` and the backdrop close it, and focus returns to the button that opened it. The drawer holds the same rail, destination rows and footer entries. From 1024 px (`expanded`) both are inline and the rail is always visible. The sheet keeps its panels mounted while closed (`keepMounted`, hidden), exactly like the inline split.
- **Right pane:** Closed on start and on blank tasks. It opens from the header toggle, a deliverable, a `Watch` pill, or a file row, and remembers the tab. The header button is a toggle that stays in place: **Show desktop and files** / **Hide desktop and files**, so closing the pane can return focus to it. It stays mounted while closed (size 0, `inert` inline; `keepMounted` in the sheet), so the desktop and terminal keep their connection. Tabs are fixed (Desktop · Files · Terminal), with no user-added panels. When the close motion finishes the inline panel also releases its box (`max-w-0`, `overflow-clip`, `contain: paint`), so a closed pane adds nothing to the page's `scrollWidth`. The **Desktop** header states this tab's own state, from the viewer, in three cases: holding the lock ("You're in control. \<Agent\> can look but won't click or type.", primary **Hand back to \<Agent\>**), refused it ("Someone else is controlling this desktop.", secondary **Take control**, which asks again), and watching (\<Agent\>'s desktop, or "Watching \<Agent\> work", secondary **Take control**). Below the frame one line states provenance: "The desktop's browser is separate from your own — sign-ins stay inside your workspace." Files group into *This task's outputs* and *Other workspace files*, and deleting asks inline (`Delete <name>?` · `Delete` / `Keep`) instead of opening a dialog.
- **Center tabs (`MainTabs`):** The header is a tab strip: the task (chat icon, title) first, then each opened file (type tag, name, close `×` on hover, when selected or when it holds keyboard focus; `Delete` or middle-click also closes), then the open view's non-file tab (`Settings`) when there is one. The close control is a 24 px button in the tab order right after its tab, so a keyboard user reaches it with `Tab` and presses `Enter` or `Space`; it is never `tabindex="-1"`. Opening a deliverable or a file row adds or selects its tab; closing selects the neighbour, then the task. Whenever the selection changes the strip scrolls the selected tab into view (`block: nearest`), every tab is capped at `max-w-40`, and the strip scrolls inside itself with its scrollbar hidden, so neither the strip nor the page grows a horizontal scrollbar. File tabs are kept per task; the view tab is not. A file tab's toolbar shows `Your files / <path>`, `Ask to revise` (attaches the file to the composer and returns to the task), `Rendered` / `Source` for Markdown, `Copy` (which reports `Copied` or `Couldn't copy`), `Full screen` / `Exit full screen` (`Esc` also leaves it), `Show in files` and `Download`. Previews are honest about state: a spinner while an image, page or PDF loads, and "Couldn't open this file · Download it instead, or ask the agent to save it again." when it can't be shown, while HTML always loads in `<iframe sandbox="allow-scripts">` from the file URL, never `srcdoc`, with a footer saying it runs in a sandbox. Unsupported types say so and offer Download.

### Border Radius Scale

Every styled frame resolves strictly to one of these four governed tiers (with `rounded` 4 px reserved for keycaps and `rounded-md` 6 px limited to Markdown inline code spans where used):

| Token | Value | Governed Elements |
| --- | --- | --- |
| `rounded-full` | `9999px` | All interactive control frames: `Button`, `IconButton`, `FileInputTrigger`, pill `ActionMenu` triggers, `Segmented` track & indicator, `ChoiceSelect` trigger, `Badge`, `StatusDot`, home suggestion rows, `Watch` pill, agent mark, active underline tab bar, file-tab close |
| `rounded-xl` | `12px` | Content containers & floating surfaces: `Composer`, `PermissionCard`, `PlanPill`, `QueuePanel`, `Deliverables`, `ErrorNotice`, `DiffPreview`, `SelectContent`, `MenuContent`, `PopoverContent`, `TooltipContent`, user message bubbles |
| `rounded-lg` | `8px` | Inner rows & nested blocks inside containers: sidebar `TaskRow`, nav rows, breadcrumb buttons, work-group activity rows and chevron well, file rows, attachment chips, `SelectItem`, `MenuItem`, `Disclosure` trigger, file/deliverable type tags, brand tile, code/terminal output `<pre>`, terminal chip |
| `rounded` | `4px` | Keyboard shortcut keycaps only |

Do NOT use `rounded-2xl` on UI frames or invent intermediate arbitrary radii.

### Depth and Overlays
- **Shadowless base UI:** In-page cards and structural containers rely on tonal steps and `1px` hairline borders—zero card drop shadows.
- **Strictly two scoped shadows:** `--shadow-pop` for `@ui-sdk/solid` top-layer overlays (`MenuContent`, `SelectContent`, `PopoverContent`, `TooltipContent`) and `--shadow-segmented` for the active `SegmentedControlIndicator` pill.
- Keep `@layer ui-sdk;` declared above `@import "tailwindcss";` at the top of [theme.css](../../web/shared/src/theme/theme.css).

---

## 6. Interaction, Focus, Keyboard & Motion

- **Composer submit & IME:** `Enter` sends; `Shift+Enter` inserts a newline; always ignore `Enter` while `event.isComposing` is true. On a device that reports `(hover: none)` — a phone or tablet keyboard — `Enter` inserts a newline instead and `Send` is the way to send, the same `hover:none` read the file-tab close uses.
- **Find in the task (`mod+F`):** with the conversation focused, `mod+F` opens a one-row find bar over the transcript. It counts the matches in the rendered text — case-insensitive substring over what is on screen, never raw JSON — as `3 of 12`, or `No matches` when there are none, and outlines the current match with `[data-find-hit]` in `accent`. `Enter` and `Shift+Enter` step forward and back with wrap; `Esc`, or `Close find`, closes it and returns focus to the control that opened it. The bar owns those keys only while it is open, so the composer keeps `Enter` and `Escape`, and `mod+F` is claimed so the browser's own find never runs alongside it.
- **Approval mode in the composer:** the agent's `mode` config is the picker in the composer toolbar, and `Shift+Tab` in the message box cycles it over the agent's own options, wrapping at the end. It works while a turn runs, because a mode is the user's decision and not the turn's. Plain `Tab` is never intercepted (focus still moves), and an agent that offers no mode leaves `Shift+Tab` alone. The labels are the agent's words, never a stronger promise: a mode is never described as more authority than the agent declared.
- **Pointer: the web apps are for a computer.** A mouse, a trackpad and a keyboard are the supported inputs; touch targets are documented for the desktop window, not enlarged for coarse pointers, because the desktop app, a tablet build and a phone build are roadmap rather than this surface. A narrow window still lays out (the rail becomes a drawer), but a touch-first layout is not a promise this document makes.
- **Never block typing:** Sending while a turn runs queues the message, and it dispatches automatically when the turn ends normally. After `Stop`, queued messages stay unsent with `Send now`. Sending while an approval is pending declines it with the agent's `reject_once` option and puts the message at the front of the queue.
- **Replay:** A tab applies `update`/`permission`/`turn` only for tasks it has attached to. When a turn ends, any approval still open is closed from its tool call's final status. "New result" dots come from a `sessions` busy→idle change on a task that isn't open.
- **Popups & dismissal:** `Escape` closes popups/menus and restores focus to the trigger.
- **Announcements:** state that changes without a pointer is announced through the shared `LiveStatus` ([status.tsx](../../web/shared/src/ui/status.tsx)): one polite `<output>` per surface, which carries `role="status"` implicitly, empty at first paint and filled with one sentence when the value changes. That covers a sign-in state, `Copied` / `Couldn't copy` and an upload. Failures stay `role="alert"` `ErrorNotice`s, and the connection banner stays the `<output>` it is.
- **Folding focuses the row it folded into:** a control that removes itself hands focus to the control that replaces it. `Escape` on an approval folds it and focuses the collapsed row's `Show`; `Show` reopens the card and returns focus to its first option; `Minimize question` focuses `Expand question`, and expanding gives focus back to `Minimize question`.
- **In-flight feedback cadence:**
  - `0–100 ms`: no spinner.
  - `100 ms–1 s`: disabled/pending state.
  - `1–3 s`: spinner or state swap.
  - `3 s+`: `Working… Ns` ticker and latest-5 step preview in `WorkBlock`, plus `PlanPill`.
- **Right pane motion:** Opening or closing from a control slides the pane's `flex-basis` over `--motion-base` with `--motion-ease-move`. Only an explicit toggle animates: dragging, task switches and restores change instantly. While it moves, the collapsing panel stays clipped (`overflow-clip`, `contain: paint`) so it can never widen the page; once the motion ends it is zero-width, clipped and inert, and the next open transitions from that zero width. Under `prefers-reduced-motion: reduce` the slide is off, so the pane jumps to its new size.
- **Admin-controlled things:** Say who decides ("Not turned on for your workspace"), offer one `Ask admin` action, then show `Asked`. Never show a raw status code or a workaround.
- **Reduced motion:** Every `animate-spin` and `animate-pulse` element MUST include `motion-reduce:animate-none`; button press-inset (`::before`), segmented indicators, disclosure chevrons and every governed motion class below disable motion cleanly under `prefers-reduced-motion: reduce`. The reduced-motion state is the resting state, never a slower one: no radius change, no 0-opacity leftover, no height left at 0.
- **Governed motion vocabulary:** the ONLY way a shared surface animates is a token plus a class from [theme.css](../../web/shared/src/theme/theme.css), never a page-local `transition-*` or `animate-*` on a top-layer part.
  - **Tokens:** `--motion-instant` (100 ms) for press feedback and popup exits, `--motion-fast` (150 ms) for hover/state swaps and popup entrances, `--motion-base` (200 ms) for collapses, panel swaps, the right pane and the tab indicator, `--motion-slow` (240 ms) for a dialog edge sliding in. Curves: `--motion-ease-out` (deliberate, no overshoot), `--motion-ease-move` (pane slides), `--motion-ease-spring` (`cubic-bezier(0.22, 1, 0.36, 1)` for entrances, collapses and the tab indicator).
  - **Classes:** `.ui-popover-motion` for `MenuContent` and `SelectContent` and, when `cards.tsx`, `sidebar.tsx` and `tools-menu.tsx` are next touched, for every `PopoverContent`; `.ui-tooltip-motion` for `TooltipContent`; `.ui-collapsible-panel` for every `CollapsiblePanel` (`Disclosure`, `ErrorNotice` details); `.ui-dialog-backdrop`, `.ui-drawer-start`, `.ui-sheet-end` for the responsive dialog overlays in [app.tsx](../../web/workspace/src/app.tsx), which keep their own transitions until that file is next touched (the RTL start/end translate flips with `:dir(rtl)`); `.ui-tab-indicator` for the shared tab underline; `.ui-icon-pop` for a check that replaces an icon; `.ui-enter` for the notice that mounts after a failure and for future calm entrances; `.ui-shimmer-text` and `.ui-hairline-beam` as the two allowed ambient effects, defined and unused until a waiting surface asks for one.
  - **Restraint:** ambient effects stay flat and token-coloured. `.ui-shimmer-text` sweeps only `ink-muted`→`ink` and falls back to solid `ink`; `.ui-hairline-beam` is a 2 px `accent` hairline with no glow, no gradient border and no new drop shadow: `--shadow-pop` and `--shadow-segmented` remain the only two shadows.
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
| Xvnc / noVNC / Cua / the guest's Chromium | **Desktop** — the pane, its tab, the machine and its control lock. The Chromium inside it is **the desktop's browser**. **Browser** is never a name for the pane or for the lock; unqualified, "browser" means the one the reader is using |
| `session/request_permission` | **Approval needed** (*"\<Agent\> would like to…"*) |
| `human_has_control` | **You're in control. \<Agent\> can look but won't click or type.** |
| Gateway `429 loftbox_budget` | **Spending limit reached — resumes at \<time\>** |
| Provider usage limit on a `user` agent | **Weekly limit reached · resets Monday 09:00** — the window and the reset exactly as the agent sent them; with neither, **Usage limit reached.** |
| Turn whose `turn` frame never arrived | **Lost the workspace connection mid-turn.** → **Reconnected. It's safe to ask the agent what happened.** |
| ACP `available_commands` / slash command | **Skill** (*Weekly update*, "· From your admin") |
| Remote MCP server / OAuth | Not shown: no connector surface exists until a connector policy does |
| Remote MCP server / OAuth | Not shown: no connector surface exists until a connector policy does |
| Gateway model id (`stub-openai-completions`, `claude-sonnet-4`) | The model's display name the admin set, with its one-line description in the picker row. The id is not a name: show it only when no name is set, and never as the label of the choice. |
| Agent on `user` sign-in, ACP `authenticate` | **Sign in to \<Agent\>** — *uses your own account, not your workspace's* |
| Vault locked and this browser has no key | **Sign in again** — *This browser doesn't have your \<Agent\> sign-in.* **Reset and sign in** — *This browser gets a new key, \<Agent\> signs in again from scratch, its local conversation history is deleted, and other browsers are signed out.* **Cancel** |
| Tenant policy denies a hosted tool | **Not turned on for your workspace** — *Your admin decides which tools your workspace can use.* |
| HTML file in a sandboxed iframe | **Shown in a sandbox: the page can't reach your workspace or sign-ins.** |

### Copy Rules
1. **Concise & direct:** Drop filler (*"please"*, *"simply"*, *"just"*, *"click here to"*).
2. **Honest state verbs:** Use progressive language while running (*"Reading…"*, *"Saving…"*); reserve completion verbs (*"Saved"*, *"Allowed"*, *"Deleted"*) for confirmed outcomes.
3. **Evidence-based errors:** State what failed, its scope, and the real next action. **Never append `"Please try again."` by default.**
4. **Unknown is not failed:** Say which fact is missing and nothing more. A limit is a wait, with the window and the reset time the agent sent — never one we guessed.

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
