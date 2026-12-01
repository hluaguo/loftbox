# Loftbox Design System

The visual, layout, component, microcopy, and interaction specification for Loftbox web apps (`web/*`), as it currently stands. The task-by-task route into these documents lives in [README.md](README.md).

---

## 1. Visual Theme & Atmosphere

Loftbox pairs a **crisp, cool-neutral workspace palette** with **flat, structured component craft** designed for sustained general knowledge work—reading reports, reviewing tables, browsing alongside an agent—rather than developer IDE density.

- **One frame, inset panels:** The window is one quiet `canvas`. The rail sits directly on it with no edge, and the conversation and right pane are inset `Panel`s (`rounded-xl border-line bg-surface`, 8 px from the window edge and from each other). Headers and toolbars inside a panel carry no hairline unless a document scrolls directly under them.
- **One left edge:** prose, work rows, cards and the composer share one `max-w-3xl` column. There is no avatar gutter and no guide rail.
- **Chrome recedes, work leads:** Neutral surfaces, 1 px hairlines, and flat cards frame the conversation, deliverable previews, and live browser without competing gradients or heavy drop shadows.
- **Color means state or primary intent:** Reserve cobalt accent and semantic hues strictly for primary actions, active selections, `caret-accent`, approvals, warnings, and compact status indicators. Idle UI and error banners stay on neutral surfaces.
- **Calm defaults, progressive disclosure:** Empty tasks stay focused; secondary metadata (VM stats, token cost, tool logs, technical error details) sits behind disclosures, popovers, and on-demand tabs.

---

## 2. Color Roles & Layer System

Canonical numeric definitions live in [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css) using one near-neutral OKLCH family (hue `262`) with cobalt `accent` (hue `262`). **Never hardcode hex, `rgb()`, `oklch()`, Tailwind palette utilities (`slate-*`, `blue-*`), or arbitrary color values in app or component code** (`loftbox-guard/no-raw-colors`).

### Three-Tier Layer Rule


| Tier                       | Token                                                   | Role                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Base / Chrome**          | `canvas`, `sunken`                                      | Window frame and rail (`canvas`), recessed code/terminal/diff fills and the composer tray (`sunken`)                                                                                                                                                                                  |
| **Reading Surface**        | `surface`                                               | The inset `Panel`s: main workspace reading column and side pane                                                                                                                                                                                                                         |
| **Elevated / Interactive** | `raised`, `chip`, `hover`, `pressed`, `segmented-track` | Composer, decision cards, approval panel, `ErrorNotice`, secondary buttons, active segmented pill, popups (`raised`); default badges, user message bubbles, file tags, attachment and quote chips (`chip`); swap-color interaction states (`hover`, `pressed`); borderless segmented track (`segmented-track`)           |
| **Hairline Border**        | `line`, `edge`, `edge-focus`, `line-strong`, `line-focus` | 1 px structural dividers (`line`, kept to one hairline and exempt from the 3:1 target), the soft outline of a control or card that its fill, label or placeholder already identifies (`edge`; `edge-focus` while the composer holds focus, where the caret is the focus indicator), and the ≥ 3:1 edge for controls that are only an outline, such as an admin input or checkbox (`line-strong`, `line-focus`) |


- **Flat structure, hairline cards:** Structural regions (sidebar, conversation, right pane) and in-page cards (`Deliverables`, `ErrorNotice`, `DiffPreview`) use tonal contrast and 1 px hairlines. Elevation shadows are strictly scoped to `--shadow-pop` (floating top-layer menus/selects/popovers/tooltips), `--shadow-card` (the composer and the cards that wait for a decision: `PermissionCard`, `QuestionCard`, `HandoffCard`) and `--shadow-segmented` (active segmented-control pill).
- **Light / Dark parity:** Both modes are defined together in [theme.css](../../web/shared/src/theme/theme.css) (`@theme` for light, `@media (prefers-color-scheme: dark)` for dark). Every UI change must be visually checked in **both** modes.
- **Contrast targets:** Body and UI text MUST meet >= 4.5:1 against its rendered background; focus rings, icons, state fills and the border of a control that is only an outline MUST meet >= 3:1; `line` and `edge` are exempt because text or fill identifies what they frame. Both are measured from the token values in [theme.css](../../web/shared/src/theme/theme.css), in both modes, by [web/workspace/test/theme.test.ts](../../web/workspace/test/theme.test.ts), which pins the control-edge pairs (`line-strong`, `line-focus` × `canvas`, `surface`, `sunken`, `raised`, `chip`, `hover`, `pressed`).

---

## 3. Typography & Scale


| Role                       | Token / Classes                                           | Use                                                                     |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Sans**                   | `--font-sans`                                             | All UI copy, headings, labels, and prose. Inter Variable (latin, latin-ext), self-hosted from `theme/fonts` under the OFL so every OS renders the same metrics; other scripts use the system font                                |
| **Mono**                   | `--font-mono`                                             | Terminal, file paths, code spans, diffs, error details                  |
| **Welcome display**        | `text-3xl font-medium tracking-tight text-ink`            | Blank-task greeting heading only (500 weight)                           |
| **Section / Dialog title** | `text-base font-semibold` or `text-sm font-semibold`      | Popover titles, Markdown `h2`–`h4`                                      |
| **Pane / Card header**     | `text-sm font-medium text-ink`                            | Top conversation header title, approval headline, deliverable filename  |
| **Body & chat prose**      | `text-[15px]/6 text-ink`                                      | Agent prose, rich text and lists; user messages retain 14px            |
| **Control & nav label**    | `text-[13px] font-medium` / `text-xs font-medium`         | Buttons, icon buttons, tabs, selects, sidebar rows, disclosure triggers |
| **Metadata & timestamps**  | `text-xs text-ink-subtle tabular-nums`                    | File sizes, relative times, context/cost readouts                       |
| **Status / Micro badge**   | `text-[10px]` / `text-[11px]` / `text-xs` (`font-medium`) | `Badge` pills (`xs` / `sm` / `md`)                                      |


- Keep numeric comparisons (`tabular-nums`) aligned and right-aligned where columns compare values.
- Single-line titles (`truncate`) MUST sit inside `min-w-0 flex-1` containers so trailing badges, timestamps, and close/action buttons never wrap or squash.

---

## 4. Component Standards

All interactive primitives live in [web/shared/src/ui/](../../web/shared/src/ui/) and wrap [`@ui-sdk/solid`](https://ui-sdk.dev/docs). **Never hand-roll ARIA widgets** (`role="menu"`, `"dialog"`, `"tablist"`, `"listbox"`, `"separator"`, `"radiogroup"`).

### Buttons and Icon Buttons ([button.tsx](../../web/shared/src/ui/button.tsx))

- **Shape & sizes:** Controls default to `rounded-lg` (8px). Sizes are `xs` (`24px`), `sm` (`28px`), `md` (`32px`, default), and `lg` (`36px`). `shape="round"` (`rounded-full`) is only for `Send` and `Stop`.
- **Variants:** `primary` (one obvious affirmative action per group, e.g., *Send*, *Allow*, *Hand back*, *Connect*), `secondary` (*New chat*, *Take control*, *Upload files*, *Always allow*, suggestion pills), `subtle` (chip-filled neutral via `--color-chip`; also `Send` while there is nothing to send), `ghost` (quiet back-out actions like *Don't allow*, *Close*, *Details*, *Download*), `danger` (irreversible destructive confirmation only—never Cancel).
- **Stationary hitbox & swap-color states:** `.ui-button-frame::before` renders the border/background layer behind labels, insetting `1px` on `:active` for enabled buttons (disabled under `prefers-reduced-motion: reduce`) while the hitbox itself stays stationary. Hover and pressed always swap semantic color tokens (`hover`, `pressed`, `accent-hover`, `accent-pressed`, `danger-hover`, `danger-pressed`)—never `opacity` hover. Disabled controls show `cursor-default` (ordinary arrow) and ignore hover/press.
- **Disabled tooltip rule:** Any `IconButton` wrapped in `Tooltip` MUST use `aria-disabled` + guarded `onClick` instead of native `disabled` so keyboard users can reach the button and read its tooltip (`__UI_SDK_STRICT__` enforces this). Its `TooltipContent` uses `.ui-tooltip-motion` (fade plus `scale(0.96)` over `--motion-instant`, from `var(--transform-origin)`), so a hint lands and leaves without a jump.

### Badges ([badge.tsx](../../web/shared/src/ui/badge.tsx))

- Non-interactive pill labels (`rounded-full select-none`) in sizes `xs` (`10px`), `sm` (`11px`, default), and `md` (`12px`).
- Tones: `neutral` (`bg-chip text-ink-muted`), `outline` (`border border-line text-ink-muted` trading 1 px padding so height matches filled badges), `accent`, `success`, `warning`, `danger`. Never build clickable buttons out of `Badge`.

### Segmented Controls ([segmented.tsx](../../web/shared/src/ui/segmented.tsx))

- Borderless track (`rounded-lg bg-segmented-track`) with sliding `rounded-md bg-raised shadow-segmented` indicator (`SegmentedControlIndicator`) and four density presets: `xs` (`24/20px`), `sm` (`28/24px`, default for composer toolbar), `md` (`32/28px`), `lg` (`38/32px`). The indicator transitions only `left`, `top`, `width` and `height`, and disables that transition under `prefers-reduced-motion`.

### Selects ([select.tsx](../../web/shared/src/ui/select.tsx))

- `ChoiceSelect` renders its `label` as a `sr-only` `SelectLabel`, so the trigger's `aria-labelledby` points at a real element. Never name the trigger with `aria-label` alone.
- The trigger is `group/select`, and its chevron turns `rotate-180` on the trigger's own `data-open` over `--motion-fast` (`motion-reduce:transition-none`), so the list's state reads before the panel arrives. The panel is `.ui-popover-motion`: it scales from `var(--transform-origin)` and leans in 4 px against the side it opened on, over `--motion-fast` with `--motion-ease-spring`. `ActionMenu`'s panel is the same surface.
- A row keeps the shared `:focus-visible` ring rather than `outline-none`, and pairs secondary copy with `text-ink-muted`: a highlighted row sits on `hover`, where `ink-subtle` falls to 4.43:1. That holds for every row that fills with `hover` — `ActionMenu` rows ([menu.tsx](../../web/shared/src/ui/menu.tsx)), rail task rows, skill rows and delivered-file rows — and [theme.test.ts](../../web/workspace/test/theme.test.ts) pins the pair. `MenuItem` and `SelectItem` rows sit on the 4 px grid (`gap-2 px-2 py-1`), never `px-2.5 py-1.5`.

### Empty States ([empty-state.tsx](../../web/shared/src/ui/empty-state.tsx))

- One centred icon tile, an `h2` title, and a muted one-liner. The title is a heading, so an empty pane or a placeholder page has somewhere to land in the document outline; never a styled `div`, and never an empty `<ul>`.

### Error Notices ([error-notice.tsx](../../web/shared/src/ui/error-notice.tsx))

- Neutral elevated card (`role="alert"`, `rounded-xl border-line bg-raised p-3`) with a small `text-danger` alert icon, normal `text-ink` headline, optional `description` / `actions`, and an optional collapsible `Details` disclosure (`@ui-sdk/solid/collapsible` showing monospace logs in `rounded-lg bg-sunken`). The panel expands through `.ui-collapsible-panel`, so its measured height and opacity move together and stop under reduced motion; the card itself arrives with `.ui-enter`, a 4 px rise and fade. A file that will not open and a dropped terminal are this notice, not an empty state or a bare line. **Never fill large error banners with red backgrounds.**

### Conversation Surfaces ([conversation.tsx](../../web/workspace/src/views/conversation.tsx), [activity.tsx](../../web/workspace/src/views/activity.tsx))

The conversation patterns below keep a long run readable: the work collapses, the result stays, and every state has one quiet place.

- **Turn layout:** User messages are right-aligned `rounded-2xl bg-chip` bubbles with no outline, with attached files as `rounded-lg bg-chip` chips above them. Everything the agent does between two user messages is one **turn**: its blocks in a `gap-3` column that starts at the composer's edge. Agent prose has no bubble and no avatar. From the send until the first block arrives, a spinner and shimmering `Working…` hold the turn's place.
- **Stable transcript:** segments, blocks and rail rows are keyed `For` lists, and Markdown blocks update by position, so streaming changes text in place. A new step never rebuilds an earlier turn ([stream-identity.test.tsx](../../web/workspace/test/stream-identity.test.tsx)), which keeps selection, open details and entrance motion honest. Switching task remounts the conversation, so it opens at its latest message.
- **Work group (`WorkBlock`):** Tool calls and thoughts that run together collapse into a single header that hugs its text (`w-fit`, chevron *after* the label).
  - *Running:* spinner plus `Working… 12s` (a live ticker from the previous boundary), or `Waiting for you… 12s` while a card or approval holds the turn. It previews the latest **5** steps, with "N earlier steps" above them. Failed steps stay pinned in that preview even when they fall outside the last five, so a failure never scrolls out of sight. The header can be clicked only when there is more to show.
  - *Done:* `Worked for 1m 12s`, collapsed by default, with no leading icon. When the span is under 1 s (replayed history), it shows plain counts instead: `Read 1 file, visited 2 pages`.
  - *Rows:* `rounded-lg px-2 py-1 text-[13px]`, with a 16 px icon slot, a truncated label and a fixed `size-[18px]` chevron slot that gets a `bg-pressed` well on hover. A row expands only when it has details (diff, text output, screenshot, or the `command` a shell step ran, shown above its output in the same `rounded-lg bg-sunken` monospace block the approval card uses). Thoughts are `ink-muted` and expand when longer than one line. A failed step keeps its `text-danger` alert icon and the word `Failed` next to the label, and its details stay available after the turn ends.
  - *Watch:* a live `fetch` (browser) or `execute` (desktop) step shows a secondary `Watch` pill that opens the Desktop tab (Flow 6).
- **Files from this reply (`Deliverables`):** Completed edits and moves in a turn become one `rounded-xl border-line p-1` list under a quiet `h2`, "File from this reply" or "N files from this reply". Each row has a `size-9 rounded-lg bg-chip` type tag (`MD`, `CSV`, `PDF`…), the file name, and a kind with its location. The row opens the file in the right pane; a hover/focus ghost `Download` link sits at the end. After 3 rows comes "Show N more". The card is honest about its own gaps: a command ran (`execute`) or a write declared no path, so some files may have changed that `changedInReply` (`web/workspace/src/state/workspace.ts`) cannot attribute — one muted line says "Some files changed in this reply may not be listed here.", and if nothing at all could be attributed the card is titled "Changed in this reply" rather than claiming a file. A turn with no changed file and no such gap renders no card.
- **Office deliverables:** Word, Excel and PowerPoint writes report their format and saved path through the ordinary file card; the file tab shows a read-only, sandboxed content preview, not an editable imitation of Office. The preview labels its limits, displays Word paragraphs, spreadsheet rows and slides in order, and keeps the existing **Ask to revise**, **Show in files**, full-screen and original-file download controls. The original editable file is never replaced by the preview.

- **Reply actions:** A ghost `xs` Copy button (`Copy reply` → `Copied` for 1.5 s) sits under each finished turn. It is always visible on the last turn and appears on hover/focus for earlier ones.
- **Approvals (`session/request_permission`):** `rounded-2xl border-edge bg-raised p-4 shadow-card`, with "&lt;Agent&gt; would like to …", the hint "Nothing changes until you choose. You can also type below to say what to do instead.", the scope row `Your files / <path>` in a `rounded-lg border-line bg-sunken` chip (left out when the diff below already names the same path), a `DiffPreview`, and right-aligned buttons (`Allow` primary, `Always allow in this task` secondary, `Don't allow` ghost). A progressive connected-tool step shows the actual app and action with its supplied arguments in a scrollable sunken block, rather than asking to approve the discovery gateway. An Office save names the destination and distinguishes a new file from an explicit replacement. A shell step whose `rawInput` carries a `command` names the command before the user decides: the headline reads "&lt;Agent&gt; would like to run a command" and the exact command sits under it as wrapped monospace in a `rounded-lg border-line bg-sunken` block, the same surface as terminal output; a call without a command keeps its own title. The decision must be possible from the card alone, so there is no "technical details" toggle and the hint and pills always show. More than three options, or a compact decision card, collapse extra options into a `More` menu while keeping the one-time allow and deny choices directly accessible; the menu keeps the agent's own words except the generic `Always allow` / `Always deny`, which read `Always allow in this task` / `Always deny in this task` so the scope is explicit. Any pill folds the card on `Escape`, leaving one 44 px "Approval needed · Show" row. Once settled, it collapses to one 13 px row: *You allowed / You declined*, or after a reload *Allowed / Not allowed / No answer needed anymore*. A declined card explains the consequence: "You declined: <action> — <Agent> will try another way or ask you.", where <action> is plain English ("run a command", "read a file", "save a file"), never a raw tool kind.
- **Structured questions (`QuestionCard`):** a clarifying question is a `rounded-2xl border-edge bg-raised shadow-card` card with a `Badge` header (`Company`), a `1 / 2` step counter when there is more than one question, and numbered choice rows that sit directly on the card with 4 px gaps, including before the free-text row, so selection and hover fills remain visually separate. The choices are one `@ui-sdk/solid/radio` `RadioGroup`: the list is a single tab stop, arrow keys move the choice, and the chosen row uses a persistent check indicator and accent-soft selection, distinct from transient hover; it remains a radio, never an `aria-pressed` button. A `Suggested` badge marks the recommended option, and a pinned "Type something else…" row turns into one inline text field. `1`–`9` picks an option too, `Skip` advances, `Minimize` folds the card to a 44 px row without losing answers, and `Send answer` dispatches the composed answer as a normal prompt once the current turn ends. Until then it explains why sending the answer is unavailable. The settled card is a `Q` / `✓` recap of every question and the chosen answer.
- **Sign-in (`SignInCardBody`, [sign-in.tsx](../../web/workspace/src/views/sign-in.tsx)):** one section row per agent on the user's own account in **Settings → Agent accounts** (hairline-separated rows in one `rounded-xl border-line` group). The label and its state sit on the left with one line of context (`<Agent> uses your own account, not your workspace's.`), and the methods are `sm` pills on the right (first primary, the rest secondary), below the label at small widths. A terminal method opens a `rounded-lg bg-sunken` monospace terminal across the row's full width, with clickable links and one input line; while it runs the row is that heading, the context line and the terminal, with no second title, repeated agent name, badge or lock tile. A device-code method shows what the provider shows: numbered steps, the URL as monospace text with **Copy**, the code in large tabular type with **Copy**, and one primary **Open link** action that opens the URL in a new tab, plus a ghost **Cancel**. **Copy** says **Copied** for two seconds, then returns, and does nothing when the clipboard is unavailable. After the answer it says "Finish signing in on &lt;host&gt;. This page continues by itself." A method that is neither is one button. A failure is an `ErrorNotice` in the row, and the pills come back. A browser without the vault key shows one muted line, "This browser doesn't have your &lt;Agent&gt; sign-in.", and **Sign in again**, which asks before it resets. A task whose agent needs signing in shows one line above the conversation instead: **Sign in to &lt;Agent&gt; to continue**, with a **Sign in** action that opens Settings.
- **Connected provider accounts:** For agents advertising account management, extend that same Settings row rather than adding a separate billing surface. The disconnected row starts with **Continue with ChatGPT** for Codex. The connected row gives the provider identity and plan prominence, then quiet **Refresh usage**, **Manage subscription** (opens ChatGPT), and **Disconnect** actions. Confirm disconnect inline, explaining that saved tasks stay and new prompts need sign-in; refuse it while the agent is working. The provider's allowance windows show their actual percent used, duration when known, and next reset in the user's time zone, with thin semantic-colored progress bars and visible numeric text. Unavailable or unreported usage has copy explaining that it is not known, never a zero bar. Refresh has its own pending state. While device authorization is active, keep the code and **Cancel** available after opening the provider's page, and explain that completion is automatic. The account card never asks for a password, API key, token, or subscription payment. Gateway-backed agents and browser-vault recovery keep their existing behavior.

- **Quotes (`QuoteChip`, `Cite in composer`):** selecting text in a reply or a preview surfaces a `Cite in composer` pill over the scroller. The excerpt becomes a removable quote chip above the composer and travels as a Markdown blockquote with `— source: <path>`; the sent message renders the same quotes above its text.
- **Workspace scope (`ScopePopover`):** the composer's quiet `Your workspace only` pill opens a `w-80` popover explaining that work stays inside workspace files, that tasks share those files, and that tools are reached in order: connected apps, then the browser inside the desktop, then the desktop itself.
- **Errors and recovery:** `ErrorNotice` inside the turn. When prose already arrived before the failure, "This reply stopped early" sits above the notice. On the last turn the notice offers `Continue task` when the turn did work worth resuming (it sends "Continue from where you stopped without repeating completed steps."), and `Send again` otherwise.
- **Jump to latest:** When the reader scrolls more than 48 px up from the bottom, a secondary `sm` pill (`Jump to latest`, arrow-down) floats bottom-center over the scroller.

### Composer Stack ([conversation.tsx](../../web/workspace/src/views/conversation.tsx))

One `max-w-3xl` column. Items 1, 2 and 4 are rows of the **tray**: a `rounded-t-xl border-line bg-sunken` sheet, inset 16 px, divided by hairlines and joined to the top of the composer, so status reads as part of the composer instead of a stack of cards. With none of them present there is no tray.

1. **Queued messages (`QueuePanel`):** the caption reads "Sends when &lt;Agent&gt; finishes", or "Not sent yet" after a Stop, when the first row offers `Send now`. Each row has an `xs` ghost remove button.
2. **Plan pill (`PlanPill`):** an `h-9` collapsible tray row showing `Step 2 of 4 · <current step>`, or `All 4 steps done`. It opens upward into the checklist. While the turn runs it is the live progress row; when the turn ends (finished, cancelled or failed) with steps still pending it stays in place marked `Ended` — the step text and the checklist stay readable, and the live hover fill goes; the current step uses a stationary dot throughout, because a plan must not keep inviting action nobody can take. A new plan from the agent clears the ended state.
3. **Composer card:** `rounded-2xl border-edge bg-raised shadow-card`, with neutral `focus-within:border-edge-focus` and `data-dragging:border-accent`. The whole card is a `FileInputDropzone`, so files can be dropped, pasted, or picked with the ghost `+` (`Attach files`). Picked files upload to the workspace first and then show as removable chips; while an upload is still running, send waits for it instead of dropping the attachment. A failed upload leaves the draft in place and explains the failure. Switching tasks cancels the pending send, while completed attachments remain with their original draft. The draft (text, attachments and quotes) is kept per tenant and per task in `localStorage` after account identification, so a reload, a task switch or a closed tab returns what was typed. The initial draft stays intact until the new task's first prompt is acknowledged. The toolbar runs: `+`, the ghost book (labeled `Skills & apps` on a wide new-task composer, see below), the approval-mode select, then on the right the "Memory N% full" warning (only at ≥70%), the reasoning select when the agent advertises it, the model select, `Stop` (secondary) while running, and the round primary `Send`. With text typed while running, `Send` becomes `Queue message`. While an approval is pending, the placeholder is "Or tell &lt;Agent&gt; what to do instead…". The toolbar adapts to its available container width: attachment, skills, Stop and Send retain their 28/32 px targets, the scope pill becomes icon-only in a compact composer, and groups can wrap onto a second row rather than crushing labels. Approval and model labels remain readable; only unusually long names truncate. The home and task use the same 720 px inner composer column.
4. **Hand-back bar (`TakeoverBanner`):** only while *this tab's* viewer holds the desktop lock. A `bg-warning-soft` tray row: hand icon, "You're using the desktop" with "&lt;Agent&gt; can look but won't click or type until you hand it back.", and a secondary `Hand back`. It sits directly above the composer and never disables it. The pane's own header carries the same state (see the right pane below), from the viewer's report, never from `/status`'s lock, which any tab may hold.

**Skills and apps menu (`ToolsMenu`):** a `w-80` popover opening upward from the book icon. **Skills** rows (book icon, title from the ACP command name, description, "· From your admin" for admin skills) insert `/name`  into the draft. An agent that offers no skills gets an empty state in the same voice: **No skills yet.** and one muted line saying the agent provides them, never a titled popover with no rows. The composer then shows an accent-soft skill chip with `Don't use <Skill>` and the command's input hint. Sent messages show the same chip instead of the slash text.

Added apps follow in an **Apps** section (their marks, inserting `Use <App> in the desktop browser to `), and the last row is always **Browse the marketplace**.

### Marketplace ([marketplace.tsx](../../web/workspace/src/views/marketplace.tsx))

- **Place:** a sidebar row (`plug`) directly under **Search tasks**, `aria-current="page"` while its tab is in front. Marketplace and Settings share the one view tab in `MainTabs`: it has the same close button as a file tab, stays open with its search while a task is in front, and Escape closes it.
- **List:** one `max-w-4xl` column: page heading, one muted line, a `h-8 rounded-lg border-edge` search field and a `Segmented` (All, Apps, Skills, Added). Sections have an `h2` over a hairline and an auto-filling grid of borderless `rounded-xl` rows that fill with `hover`: a `size-10 rounded-xl border-line` tile, the name, one `ink-muted` line. An app row opens its page and carries its own `Add <App>` / `Remove <App>` icon button; a skill row fills the composer.
- **Marks:** one colour, `currentColor`, from Simple Icons (CC0) in `state/app-marks.ts`; an app without a mark there shows its initial. They identify the app and are not part of the icon set.
- **App page:** a back button, the tile at `size-14`, **Use in a task** (primary) and **Add**/**Remove** (secondary), **Try asking** suggestions, and **How it works**: sign in yourself on the desktop, what the agent can do there, and that the admin decides which sites open. Escape returns to the row it came from; on the list Escape clears the search first.

### Routines

Management actions use a named row menu; due reminders have a restrained warning indicator. Editing reveals and focuses the form, and Cancel or Save returns focus to the originating control. Repeat is visibly labeled. A sidebar row after Marketplace opens a closable center-pane view. A single column contains the heading, New routine, and a list of saved instructions with the next due reminder, cadence and pause state. The inline editor has labelled name, instructions, repeat and local date/time fields, with the time zone stated explicitly. Prepare task fills the normal new-task draft, never submits it. Mark handled advances a due reminder; it is not a claim that an agent completed the task. Deletion requires inline confirmation.

### Home (`Welcome`)

A centered `What should we work on?` heading sits about 22vh from the top, with the composer below it and then three suggestion rows. Each row is an `h-9 rounded-lg` ghost row with a 16 px icon and a truncated label, left-aligned under the composer. Suggestions are shown on an empty draft. Clicking one **fills** the composer and focuses it; it never sends or replaces existing typed text. Hovering previews the full prompt as the composer placeholder. A ghost `xs` "Show other ideas" button (shuffle icon) appears on hover/focus of the list.

### Tabs, Split Panes, Icons & Spinners ([tabs.tsx](../../web/shared/src/ui/tabs.tsx), [split.tsx](../../web/shared/src/ui/split.tsx), [icon.tsx](../../web/shared/src/ui/icon.tsx))

- **Pill `PaneTabs`:** Tab labels sit in a `gap-1` row above one sliding `h-7 rounded-lg bg-hover` pill (`SlidingTabIndicator`, styled by `.ui-tab-indicator`) that follows the selected tab on `left` and `width` over `--motion-base` with `--motion-ease-spring`. The first placement does not animate (`data-activation-direction="none"`), and `motion-reduce:transition-none` stops the slide. `tabClass` and `SlidingTabIndicator` are exported from [tabs.tsx](../../web/shared/src/ui/tabs.tsx) and `MainTabs` uses the same pair. While a task has nothing else open, `MainTabs` draws no pill, so the header reads as a title rather than a strip of one. The tab list is `relative` and is never itself the scroller: `MainTabs` scrolls a wrapper around it, because the measured `--active-tab-*` offsets are only true while the list's own `scrollLeft` is zero. Wrap decorative tab icons in `<TabsTabIcon>` so they never pollute tab accessible names.
- **`SplitView`:** the gap between two panels is the resize handle; a short grip appears on hover, drag or focus. The pane has a 320 px minimum and the conversation a 400 px minimum, measured in pixels, so settled controls cannot be clipped. When opened or closed explicitly the pane is uncovered rather than squashed while it slides.
- **`keepMounted` panels:** Live panels (`desktop`, `terminal`) set `keepMounted: true` and style `TabsPanel` with `hidden ... data-selected:flex` so inactive panels stay hidden in Tailwind v4 without losing WebSocket/iframe state.
- **Icons & compositor-only `Spinner`:** `Icon` uses crisp `1.5` stroke weight; `Spinner` applies `animate-spin` to an HTML wrapper `<span>` around a static `<svg>` with `motion-reduce:animate-none`.

### Unbuilt Backends

- A backend that is not built gets no interface. Nothing in an app marks a seam as stubbed or prototype: what ships is what runs, and a surface whose backend is missing waits for the backend.

---

## 5. Spacing, Radius & Depth

### Spacing rhythm

Use 4, 8, 12, 16, 24 and 32 px for macro spacing; 2, 6 and 10 px are reserved for optical spacing inside compact components. Reading surfaces share the task column; discovery and data-heavy tables may be wider.

### Border Radius Scale

Every styled frame resolves strictly to one of these governed tiers:


| Token          | Value    | Governed Elements                                                                                                                                                                                                                                                                                          |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rounded-full` | `9999px` | `Send`, `Stop`, `Badge`, `StatusDot`, skill chips, the resize grip |
| `rounded-2xl` | `16px` | `Composer`, `PermissionCard`, `QuestionCard`, `HandoffCard`, user message bubbles |
| `rounded-xl` | `12px` | Panels and floating surfaces: `Panel`, the composer tray, `Deliverables`, `ErrorNotice`, `DiffPreview`, `SelectContent`, `MenuContent`, `PopoverContent`, the find bar |
| `rounded-lg` | `8px` | Controls and inner rows: `Button`, `IconButton`, `ChoiceSelect` and menu triggers, tabs and the tab pill, `Segmented` track, rail rows, work rows, file rows, `SelectItem`, `MenuItem`, `TooltipContent`, attachment chips, type tags, the `Mark` tile, code/terminal output |
| `rounded-md` | `6px` | The `Segmented` indicator, file-tab close, Markdown inline code |
| `rounded`      | `4px`    | Keyboard shortcut keycaps only                                                                                                                                                                                                                                                                             |


Do NOT invent intermediate arbitrary radii.

### Depth and Overlays

- **Quiet base UI:** In-page structure relies on tonal steps and `1px` hairline borders.
- **Strictly three scoped shadows:** `--shadow-pop` for `@ui-sdk/solid` top-layer overlays (`MenuContent`, `SelectContent`, `PopoverContent`, `TooltipContent`), `--shadow-card` for the composer and decision cards, and `--shadow-segmented` for the active `SegmentedControlIndicator`.
- Keep `@layer ui-sdk;` declared above `@import "tailwindcss";` at the top of [theme.css](../../web/shared/src/theme/theme.css).

---

## 6. Interaction, Focus, Keyboard & Motion

- **Composer submit & IME:** `Enter` sends; `Shift+Enter` inserts a newline; always ignore `Enter` while `event.isComposing` is true. On a device that reports `(hover: none)` — a phone or tablet keyboard — `Enter` inserts a newline instead and `Send` is the way to send, the same `hover:none` read the file-tab close uses.
- **Find in the task (`mod+F`):** with the conversation focused, `mod+F` opens a one-row find bar over the transcript. It counts the matches in the rendered text — case-insensitive substring over what is on screen, never raw JSON — as `3 of 12`, or `No matches` when there are none, and outlines the current match with `[data-find-hit]` in `accent`. `Enter` and `Shift+Enter` step forward and back with wrap; `Esc`, or `Close find`, closes it and returns focus to the control that opened it. The bar owns those keys only while it is open, so the composer keeps `Enter` and `Escape`, and `mod+F` is claimed so the browser's own find never runs alongside it.
- **Approval mode in the composer:** the agent’s `mode` config is an explicitly operated picker throughout a turn. Tab and Shift+Tab retain ordinary focus navigation; neither changes permission policy. Labels are the agent’s words, never a stronger promise.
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
- **Right pane motion:** Closing from inside the inline pane returns focus to its visible toggle. Opening or closing from a control slides the pane's `flex-basis` over `--motion-base` with `--motion-ease-spring`. Only an explicit toggle animates: dragging, task switches and restores change instantly. While it moves, the collapsing panel stays clipped (`overflow-clip`, `contain: paint`) so it can never widen the page; once the motion ends it is zero-width, clipped and inert, and the next open transitions from that zero width. Under `prefers-reduced-motion: reduce` the slide is off, so the pane jumps to its new size.
- **Admin-controlled things:** Say who decides ("Not turned on for your workspace"), offer one `Ask admin` action, then show `Asked`. Never show a raw status code or a workaround.
- **Reduced motion:** Every `animate-spin` and `animate-pulse` element MUST include `motion-reduce:animate-none`; button press-inset (`::before`), segmented indicators, disclosure chevrons and every governed motion class below disable motion cleanly under `prefers-reduced-motion: reduce`. The reduced-motion state is the resting state, never a slower one: no radius change, no 0-opacity leftover, no height left at 0.
- **Governed motion vocabulary:** the ONLY way a shared surface animates is a token plus a class from [theme.css](../../web/shared/src/theme/theme.css), never a page-local `transition-*` or `animate-*` on a top-layer part.
  - **Tokens:** `--motion-instant` (100 ms) for press feedback and popup exits, `--motion-fast` (150 ms) for hover/state swaps and popup entrances, `--motion-base` (200 ms) for collapses, panel swaps, the right pane and the tab indicator, `--motion-slow` (240 ms) for a dialog edge sliding in. Curves: `--motion-ease-out` (deliberate, no overshoot), `--motion-ease-move` (pane slides), `--motion-ease-spring` (`cubic-bezier(0.22, 1, 0.36, 1)` for entrances, collapses and the tab indicator).
  - **Classes:** `.ui-popover-motion` for `MenuContent` and `SelectContent` and, when `cards.tsx`, `sidebar.tsx` and `tools-menu.tsx` are next touched, for every `PopoverContent`; `.ui-tooltip-motion` for `TooltipContent`; `.ui-collapsible-panel` for every `CollapsiblePanel` (`Disclosure`, `ErrorNotice` details); `.ui-dialog-backdrop`, `.ui-drawer-start`, `.ui-sheet-end` for the responsive dialog overlays in [app.tsx](../../web/workspace/src/app.tsx), which keep their own transitions until that file is next touched (the RTL start/end translate flips with `:dir(rtl)`); `.ui-tab-indicator` for the shared tab underline; `.ui-icon-pop` for a check that replaces an icon; `.ui-enter` for the notice that mounts after a failure and for calm entrances (turns, messages, work steps, decision cards); `.ui-scroll-fade` (a static mask, not motion) for the transcript and rail, so content fades under the header and composer instead of meeting a hairline; `.ui-shimmer-text` and `.ui-hairline-beam` as reserved ambient effects; `.ui-drag-beam` activates the hairline only during a drag. Processing now uses a single spinner by default.
  - **Restraint:** use one ambient effect for processing; an idle composer has no running animation, a drag alone activates its hairline, and a human decision is stationary. User-driven work disclosures use measured-height motion; history replay stays still. Ambient effects stay flat and token-coloured. `.ui-shimmer-text` sweeps only `ink-muted`→`ink` and falls back to solid `ink`; `.ui-hairline-beam` is a 2 px `accent` hairline with no glow, no gradient border and no new drop shadow: `--shadow-pop`, `--shadow-card` and `--shadow-segmented` remain the only shadows.
- **Agent-ready controls:** Every interactive control MUST use a `@ui-sdk/solid` primitive with a unique, descriptive accessible name verified by `createAgent().snapshot()` (no colliding substring labels across sibling row actions).
- **Reactive discipline:** Never write raw `createEffect`, `onMount`, or `onCleanup` in app code (`loftbox-guard/no-raw-effect`—use [effects.ts](../../web/shared/src/effects.ts)); never read `<Show>` accessors outside JSX tracking scopes.

---

## 7. Voice & Microcopy

### Terminology


| Internal / Technical Term                                       | User-Facing Copy                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACP session / thread                                            | **Task** (never "chat" in UI copy)                                                                                                                                                                                                                                     |
| Tool `edit` diff summary                                        | **File from this reply** / **Saved to your files**                                                                                                                                                                                                                     |
| Tool-call run / `agent_thought_chunk`                           | **Working… 12s** → **Worked for 42s**, or plain counts (*Read 1 file, visited 2 pages*)                                                                                                                                                                                |
| `plan` update                                                   | **Step 2 of 4 · &lt;step&gt;**                                                                                                                                                                                                                                         |
| Prompt sent during a running turn                               | **Queued** — *Sends when &lt;Agent&gt; finishes*                                                                                                                                                                                                                       |
| `usage_update` context fill                                     | Hidden until ≥70%: **Memory 82% full**                                                                                                                                                                                                                                 |
| Xvnc / noVNC / Cua / the guest's Chromium                       | **Desktop** — the pane, its tab, the machine and its control lock. The Chromium inside it is **the desktop's browser**. **Browser** is never a name for the pane or for the lock; unqualified, "browser" means the one the reader is using                             |
| `session/request_permission`                                    | **Approval needed** (*"&lt;Agent&gt; would like to…"*)                                                                                                                                                                                                                 |
| `human_has_control`                                             | **You're in control. &lt;Agent&gt; can look but won't click or type.**                                                                                                                                                                                                 |
| Gateway `429 loftbox_budget`                                    | **Spending limit reached — resumes at &lt;time&gt;**                                                                                                                                                                                                                   |
| Provider usage limit on a `user` agent                          | **Weekly limit reached · resets Monday 09:00** — the window and the reset exactly as the agent sent them; with neither, **Usage limit reached.**                                                                                                                       |
| Turn whose `turn` frame never arrived                           | **Lost the workspace connection mid-turn.** → **Reconnected. It's safe to ask the agent what happened.**                                                                                                                                                               |
| ACP `available_commands` / slash command                        | **Skill** (*Weekly update*, "· From your admin")                                                                                                                                                                                                                       |
| Admin-provided MCP connector | Marketplace uses the matching app detail or lists it under Connectors. Show the optional provider sign-in link. Use in a task names the connector. |
| A website the agent uses through the desktop browser | **App** in the **Marketplace** (*Add*, *Use in a task*), never "connected" |
| Gateway model id (`stub-openai-completions`, `claude-sonnet-4`) | The model's display name the admin set, with its one-line description in the picker row. The id is not a name: show it only when no name is set, and never as the label of the choice.                                                                                 |
| Agent on `user` sign-in, ACP `authenticate`                     | **Sign in to &lt;Agent&gt;** — *uses your own account, not your workspace's*                                                                                                                                                                                           |
| Vault locked and this browser has no key                        | **Sign in again** — *This browser doesn't have your &lt;Agent&gt; sign-in.* **Reset and sign in** — *This browser gets a new key, &lt;Agent&gt; signs in again from scratch, its local conversation history is deleted, and other browsers are signed out.* **Cancel** |
| Tenant policy denies a hosted tool                              | **Not turned on for your workspace** — *Your admin decides which tools your workspace can use.*                                                                                                                                                                        |
| HTML file in a sandboxed iframe                                 | **Shown in a sandbox: the page can't reach your workspace or sign-ins.**                                                                                                                                                                                               |


### Copy Rules

1. **Concise & direct:** Drop filler (*"please"*, *"simply"*, *"just"*, *"click here to"*).
2. **Honest state verbs:** Use progressive language while running (*"Reading…"*, *"Saving…"*); reserve completion verbs (*"Saved"*, *"Allowed"*, *"Deleted"*) for confirmed outcomes.
3. **Evidence-based errors:** State what failed, its scope, and the real next action. **Never append `"Please try again."` by default.**
4. **Unknown is not failed:** Say which fact is missing and nothing more. A limit is a wait, with the window and the reset time the agent sent — never one we guessed.

---

## 8. Governance & Delivery Gate

### Four Truths


| Truth            | Canonical Source                                                                                                | Enforces                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **Rules**        | This document + [PRINCIPLES.md](../product-rules/PRINCIPLES.md) + [userflows.md](../product-rules/userflows.md) | Interaction, layout, copy, and product boundaries  |
| **Token Values** | [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css)                                          | Single Light/Dark OKLCH value source               |
| **Inventory**    | [loftbox-design-system.md](loftbox-design-system.md)                                                            | Surfaces and shared UI primitives                 |
| **Visual**       | Real Chromium Light & Dark screenshots                                                                          | Contrast, layout, focus, and zero console warnings |


### Required Gates Before Merging UI Work

1. **Static & boundary lint:** `node lint/oxlint/run.mjs .` and `pnpm --dir lint/oxlint test` pass with zero findings and `lint/exemptions.json` budget `0`.
2. **Vite dependency rule:** Every app `vite.config.ts` keeps `optimizeDeps: { exclude: ["@ui-sdk/core"] }`.
3. **Typecheck & tests:** `tsc --noEmit` and `vitest run` pass with `Reflect.set(globalThis, "__UI_SDK_STRICT__", true)` enabled, plus a `createAgent()` snapshot & action test covering all controls.
4. **Real browser check:** Verify Light and Dark modes visually and confirm zero console errors or Solid reactivity warnings.
5. **No prose-only fixes:** Any recurring UI bug becomes a `loftbox-guard` rule, test assertion, or shared primitive fix.
