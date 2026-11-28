# UI review, 2026-11

The design system as it is used, rather than as it is described: accessibility, keyboard and pointer behaviour, motion, drift from the tokens and radii in [DESIGN.md](DESIGN.md), and where the three apps disagree. The first pass fixed three defects in `web/shared`; the second pass took the three high findings — the control-edge token, the hand-rolled overlays, and the two app shells — each reproduced by a failing test before the fix and kept as a permanent one. What remains is listed with the file each would touch.

## How this was checked

Paths of the form `views/<file>` below are `web/workspace/src/views/<file>`.

- Read `web/shared/src/ui/**`, [theme.css](../../web/shared/src/theme/theme.css), [effects.ts](../../web/shared/src/effects.ts), and every consumer in `web/workspace/src`, `web/portal/src` and `web/admin/src`.
- Contrast was computed from the OKLCH values in `theme.css` (OKLCH → RGB → WCAG relative luminance), Light and Dark, for each documented pairing plus the pairs the code actually renders, and the control-edge pairs are now pinned by [theme.test.ts](../../web/workspace/test/theme.test.ts). No browser was started, so nothing here is measured from a screenshot.
- Not checked: a real browser at either colour scheme, the guest (`loftdev up`, `/status`, ACP, desktop, terminal), any screen reader, and the lint gates (`loftbox-vet`, `loft-oxlint`) — the host killed the first attempt for memory, so the rules that would catch raw colours and palette classes were applied by reading.

Severity: **high** blocks a documented requirement today, **medium** is a real defect with a workaround, **low** is drift or polish.

## Findings

| # | Area | Severity | Where | Finding | State |
|---|---|---|---|---|---|
| 1 | Contrast | high | `web/shared/src/theme/theme.css:18`, `:58` | `line-strong`, the token for "interactive control outlines", was 1.73:1 (Light) and 1.79:1 (Dark) against `raised`, so every `secondary` button, the composer box and the approval card missed the ≥ 3:1 control-edge target in DESIGN.md §2. | **Fixed**: `line-strong` and `line-focus` raised in both modes, pinned by `web/workspace/test/theme.test.ts` and token-decision-table.md |
| 2 | Keyboard | high | `web/workspace/src/app.tsx:454`, `:479` | The right-pane sheet and the tasks drawer were hand-rolled overlays: `inert` while closed, `Escape` at `app.tsx:138`, but nothing trapped focus while open and nothing returned it on close, so Tab walked into the conversation behind the sheet. | **Fixed**: both are `@ui-sdk/solid` `Dialog` parts, pinned by `web/workspace/test/overlays.test.tsx` |
| 3 | Three apps | high | `web/portal/src/app.tsx:1-10`, `web/admin/src/app.tsx:1-10` | Portal and admin were shells that rendered one centred `h1` and used none of `web/shared/src/ui`, so the primitives below were exercised by `web/workspace` alone. | **Fixed**: both shells are now `h1` plus a shared `EmptyState` whose title is the `h2`, pinned by each app's `shell.test.tsx` |
| 4 | Contrast | medium | `web/workspace/src/views/sidebar.tsx:68`, `views/tools-menu.tsx:71`, `views/conversation.tsx:246` | `ink-subtle` as secondary copy inside a row that highlights to `hover`: 4.27:1 in Light, under the 4.5:1 body target, and the token table gives that role to `ink-muted`. The same bug in `web/shared` was fixed (fix 1). | **Fixed**: the three rows read `text-ink-muted`, pinned by the three contrast tests in `web/workspace/test/a11y-contrast.test.tsx` |
| 5 | ARIA | medium | `web/workspace/src/views/cards.tsx:344` | Question choices are a single-choice list marked with `aria-pressed` on plain buttons, so nothing announces the group or which option is chosen. `@ui-sdk/solid/radio` already ships the group. | **Fixed**: the choices are one `RadioGroup` with a single tab stop and arrow selection, pinned by `web/workspace/test/a11y-keyboard.test.tsx` |
| 6 | Announcement | medium | `views/connectors.tsx:11-38`, `views/settings.tsx:63`, `views/conversation.tsx:424`, `views/conversation.tsx:849`, `views/file-preview.tsx:227` | Async state changes are silent: connector state words, the sign-in state line, `Copied`/`Couldn't copy`, the upload count. Only the connection banner (`app.tsx:330`, an `<output>`) and `ErrorNotice` (`role="alert"`) announce. | **Fixed**: the shared `LiveStatus` gives each surface a silent-at-first-paint polite region, pinned by `web/workspace/test/a11y-announcements.test.tsx` |
| 7 | Headings | medium | `views/main-tabs.tsx:40` with `views/conversation.tsx:1077`, `views/settings.tsx:41`, `views/connectors.tsx:72` | Two `h1` on screen at once: the header's screen-reader-only task title plus the welcome heading, or the Settings/Connectors heading inside a panel. | **Fixed**: the header task title is a tab label only, so each view owns one `h1`, pinned by `web/workspace/test/a11y-headings.test.tsx` |
| 8 | Headings | medium | `views/conversation.tsx:231`, `views/rich-text.tsx:60` | `h3` with no `h2` above it: the deliverables card title, and every Markdown heading (`#`, `##` and `###` all become `h3`). | **Fixed**: the deliverables title is an `h2` and Markdown maps `#`/`##`/`###` to `h2`/`h3`/`h4`, pinned by `web/workspace/test/a11y-headings.test.tsx` |
| 9 | Keyboard | medium | `views/main-tabs.tsx:62-66` | The file-tab close button is `tabindex={-1}`, 20 px, and `opacity-0` until hover: keyboard users cannot reach the one control that closes a tab (they need `Delete` on the tab). | **Fixed**: a 24 px close button in the tab order, shown on focus, pinned by `web/workspace/test/a11y-keyboard.test.tsx` |
| 10 | Focus | medium | `views/conversation.tsx:377-381`, `views/cards.tsx:326-332` | Folding an approval on `Escape` or minimising a question removes the element that had focus and nothing takes it: the collapsed row's `Show` (`conversation.tsx:340`) and `Expand question` (`cards.tsx:311`) are not focused. | **Fixed**: folding focuses `Show` and reopening focuses the first option; minimising focuses `Expand question` and expanding focuses `Minimize question`, pinned by `web/workspace/test/a11y-keyboard.test.tsx` |
| 11 | Targets | medium | `views/conversation.tsx:862`, `:866`, `:149`, `:161`; `views/main-tabs.tsx:66`; `views/connectors.tsx:19`; `web/shared/src/ui/stub-notice.tsx:11` | Touch targets of 20–28 px with no coarse-pointer enlargement: Send, Stop, the chip remove buttons, the tab close, `Connect`, the stub notice. DESIGN.md asks for 44 px only for the collapsed approval row, so this is a rule gap as much as a code gap. | Left: shared sizes plus those views |
| 12 | Pointer | medium | `views/conversation.tsx:255`, `:1121` | `opacity-0` affordances with no `[@media(hover:none)]:opacity-100`: the deliverable download link and `Show other ideas` stay invisible on a touch screen (they are still tappable, blind). `side-pane.tsx:118` and `:126` do add the rule. | Left: `conversation.tsx` |
| 13 | Drift | medium | `web/workspace/src/views/activity.tsx:164`, `app.tsx:259`, `views/tools-menu.tsx:38`, `views/side-pane.tsx:268`, `views/sign-in.tsx:128`, `views/sidebar.tsx:83`, `:226`, `:235`, `:317`, `views/file-preview.tsx:241`, `views/conversation.tsx:255`, `:383`, `:397`, `:830`, `:1002` | Fifteen controls rebuild `ui-button-frame ui-btn-*` by hand instead of using `Button`/`IconButton`, with heights and text sizes retyped each time. A change to a variant in `theme.css` reaches these by accident, not by design. | Left: those views |
| 14 | Radii | medium | `views/main-tabs.tsx:59`, `:66`, `views/side-pane.tsx:229`, `:245`, `views/rich-text.tsx:45`, `views/connectors.tsx:83` | Radii outside the four governed tiers: `rounded` on the file type tag (the doc says `rounded-lg`), the tab close, both breadcrumb buttons and Markdown inline code (the doc says `rounded-md`), and `rounded-md` on the connector letter tile, which the doc limits to code spans. | **Fixed**: the file type tag and both breadcrumb buttons are `rounded-lg`, the tab close is `rounded-full`, Markdown inline code is `rounded-md`, and the connector letter tile is `rounded-lg`; pinned by *every radius named by the review resolves to a governed tier* in `web/workspace/test/ui-review.test.tsx` |
| 15 | Tokens | medium | `views/conversation.tsx:206`, `:767` | Skill chips paint `text-accent` on `bg-accent-soft`; the token table pairs `accent-soft` with `accent-ink`. It passes contrast (5.32:1 Light, 4.97:1 Dark) but ignores the pairing, so the chip does not match the deliverable tag beside it. | Left: `conversation.tsx` |
| 16 | Consistency | medium | `views/connectors.tsx:11-16`, `views/cards.tsx:163`, `views/sidebar.tsx:209`, `views/settings.tsx:63` | One state, four renderings: `✓ Connected` in words, a bare check icon, a `StatusDot` plus a word, and a plain word in the settings row. | Left: pick one `Badge`/`StatusDot` pattern per surface |
| 17 | Consistency | medium | `views/cards.tsx:187` vs `views/side-pane.tsx:41`; `views/conversation.tsx:898` vs `views/side-pane.tsx:41`; `views/cards.tsx:141` vs `views/connectors.tsx:19`; `views/file-preview.tsx:238` vs `views/conversation.tsx:255` and `views/side-pane.tsx:117` | The same action in different variants: `Take control` is primary in the card and secondary in the pane; `Hand back` is secondary in the banner (DESIGN.md §4 lists *Hand back* under primary) and primary in the pane; `Connect` is primary in the card and secondary on the Connectors page; `Download` is a secondary pill, a ghost icon and a bare link. | **Fixed** for `views/cards.tsx`, `views/side-pane.tsx`, `views/connectors.tsx` and `views/file-preview.tsx`: *Take control* is secondary, *Hand back* primary, *Connect* primary and *Download* ghost; `views/conversation.tsx` keeps its banner and bare link with the surface another worker owns. Pinned by the `test.each` table in `web/workspace/test/ui-review.test.tsx` |
| 18 | Consistency | medium | `views/side-pane.tsx:284`, `views/sidebar.tsx:341`, `views/connectors.tsx:79` | Three empty states: `EmptyState`, a bare `p`, and an empty `<ul>` with no state at all when the catalog is empty. | **Fixed** for `views/side-pane.tsx` and `views/connectors.tsx`: the empty catalog and the empty folder are the shared `EmptyState`, pinned by the two empty-state tests in `web/workspace/test/ui-review.test.tsx`; `views/sidebar.tsx` stays with the surface another worker owns |
| 19 | Consistency | medium | `views/conversation.tsx:533`, `views/side-pane.tsx:277` vs `views/file-preview.tsx:249`, `:275`, `:300`, `views/side-pane.tsx:376` | Two failure shapes: `ErrorNotice` for an error, `EmptyState` with an alert icon for a file that will not open, and a bare `p` for a dropped terminal. | **Fixed** for `views/file-preview.tsx` and `views/side-pane.tsx`: an unopenable file and a dropped terminal are `ErrorNotice`, pinned by the two failure tests in `web/workspace/test/ui-review.test.tsx`; `views/conversation.tsx` stays with the surface another worker owns |
| 20 | Keyboard | low | `app.tsx:138-145` | The document `Escape` handler checked `defaultPrevented` only for the center view, so a component that consumed the key could still have the drawer or sheet closed by the same press. | **Fixed** with finding 2: the handler now returns on `defaultPrevented` and leaves overlay dismissal to the dialog |
| 21 | Headings | low | `web/shared/src/ui/empty-state.tsx:10` | The empty-state title was a `div`, so no empty pane had a heading to navigate to. | **Fixed** with finding 3: the title is an `h2`, which is what gives both shells a section heading |
| 22 | Focus | low | `views/settings.tsx:41`, `views/connectors.tsx:72` | The focus target heading sets `outline-none`, so a keyboard user who opens Settings or Connectors gets no visible indication of where focus landed. | **Fixed**: `outline-none` is gone from both headings, pinned by *the focus target headings keep the shared focus ring* in `web/workspace/test/ui-review.test.tsx` |
| 23 | Motion | low | `web/shared/src/ui/segmented.tsx:36` | The sliding indicator uses `transition-all`, so it animates every property it inherits rather than the position and size it is documented to slide. It does disable itself under `prefers-reduced-motion`. | **Fixed**: the indicator transitions `left`, `top`, `width` and `height` only and keeps `motion-reduce:transition-none`; pinned by *the segmented indicator animates only its position and size* in `web/workspace/test/primitives.test.tsx` |
| 24 | Tokens | low | `web/shared/src/ui/stub-notice.tsx:11` | `border-warning/35` is an opacity modifier the token table does not define, on the one control whose purpose is to be noticed. | **Fixed**: the trigger border is the governed `border-warning`; `border-warning/35` was not a documented emphasis. Pinned by *the stub notice border uses the governed warning token* in `web/workspace/test/primitives.test.tsx` |
| 25 | Spacing | low | `web/shared/src/ui/button.tsx:22-24`, `badge.tsx:17-19`, `web/workspace/src/views/activity.tsx:36` and most rows | Off-grid spacing: `px-2.5`, `px-3.5`, `py-1.5`, `gap-2.5`, `size-[18px]`, `pt-3.5`. `h-9.5` on the `lg` segmented track is the documented 38 px, so it is exempt. | **Fixed** for `web/shared/src/ui/button.tsx`, `badge.tsx`, `stub-notice.tsx`, `segmented.tsx`, `tabs.tsx` and the workspace views this pass owns: the named 6/10/14 px paddings and gaps are on the 4 px scale, pinned by *the touched surfaces keep their padding on the 4 px grid* in `web/workspace/test/ui-review.test.tsx`. The 2 px `-0.5` optical steps and 14 px icons stay; `views/activity.tsx` stays with the surface another worker owns |
| 26 | Structure | low | `views/tabs.tsx` equivalent in `views/main-tabs.tsx:13-14` | The underline tab is implemented twice: `web/shared/src/ui/tabs.tsx:37` and the app's `tabClass`. A style change to one misses the other. | **Fixed**: `underlineTabClass` is exported once from `web/shared/src/ui/tabs.tsx` and used by both `PaneTabs` and `MainTabs`, pinned by *the task and pane tabs share one underline implementation* in `web/workspace/test/ui-review.test.tsx` |
| 27 | Copy | low | `views/conversation.tsx:895`, `views/cards.tsx:184`, `views/side-pane.tsx:36` | "You're using the desktop" appears in the banner and the card title, while the pane says "You're in control." DESIGN.md §7 gives the second wording as the term; the first is the §4 banner copy, so the two are both documented and should be reconciled. | Left: docs decision |
| 28 | Copy | low | `views/conversation.tsx:138` | The agent mark carries a screen-reader-only copy of the agent name on every turn, so a long task announces it once per turn. | **Fixed**: the mark is decorative and the turn no longer repeats the name, while the composer still names the agent; pinned by *the agent mark is decorative and does not repeat the agent name* in `web/workspace/test/conversation-ux.test.tsx` |

Counts: 3 high, 16 medium, 9 low. Twenty-two are fixed: findings 1, 2, 3, 20 and 21 in the first two passes, 14, 17, 18, 19, 22, 23, 24, 25, 26 and 28 in the third, and 4, 5, 6, 7, 8, 9 and 10 in the fourth. Five medium and one low finding remain queued below.

## Fixed this round, with the reproduction

Each finding was reproduced on the tree before the code changed, and each reproduction is now a permanent test.

1. **The token (finding 1).** `cd web/workspace && pnpm vitest run test/theme.test.ts` reads `theme.css`, converts every `oklch()` token, and asserts `line-strong` and `line-focus` reach 3:1 on `canvas`, `surface`, `sunken`, `raised`, `chip`, `hover` and `pressed` in both modes.
   - Before: `2 failed | 2 passed` — `line-strong on canvas, light: expected 1.6365 to be greater than or equal to 3`, `line-strong on canvas, dark: expected 1.8857 …`.
   - After: `4 passed`.
   - Values, Light then Dark: `line-strong` `oklch(0.822 0.009 255)` → `oklch(0.585 0.009 255)` and `oklch(0.375 0.01 260)` → `oklch(0.582 0.009 260)`. Worst pair 3.07:1 Light and 3.08:1 Dark, both on `pressed`; best 4.19:1 and 4.64:1. `line-focus` moved with it, `oklch(0.64 0.012 255)` → `oklch(0.52 0.012 255)` and `oklch(0.52 0.012 260)` → `oklch(0.655 0.012 260)`, so the composer's focus border stays a visible step stronger than its resting border (4.03:1 and 4.12:1 at worst) instead of becoming lighter than it. `line` is untouched: the same test pins it under 2:1, so the structural hairline stays a hairline.
   - `token-decision-table.md` and DESIGN.md §2 now carry the values and the rule the test enforces.
2. **Focus containment (finding 2).** `cd web/workspace && pnpm vitest run test/overlays.test.tsx`.
   - Before: `6 failed` — `the side sheet takes focus when it opens … expected false to be true`, `Escape from inside the side sheet returns focus to the button that opened it … expected <button> to be <button>`, `the side sheet backdrop is a presentation layer, not a tab stop … expected null to be 'presentation'`, and the same three for the tasks drawer.
   - After: `7 passed`.
   - The sheet and the drawer are now `Dialog` + `DialogBackdrop` + `DialogContent` with a screen-reader-only `DialogTitle`. The tests pin that focus enters the panel, that `Escape` from inside returns it to the button that opened it, that the backdrop is a presentation layer with no tab stop, and that `Escape` closes the sheet without closing the Settings view behind it. The desktop iframe and the terminal stay mounted because the sheet's content is `keepMounted`; `app.test.tsx` now asserts the closed panel through `hidden` rather than the old `inert`.
   - One knock-on change: the header's pane button is a toggle that stays in place (`Show desktop and files` / `Hide desktop and files`). It used to unmount while the pane was open, which left the dialog with no trigger to hand focus back to. DESIGN.md §5 records it.
3. **The two app shells (finding 3).** `cd web/portal && pnpm test` and `cd web/admin && pnpm test`.
   - Before, in both apps: `1 failed | 1 passed` — `the portal shell has one page heading and one section heading … expected [ 'H1' ] to deeply equal [ 'H1', 'H2' ]`.
   - After: `2 passed` in each.
   - Each shell is one `h1` and a shared `EmptyState` (icon, `h2` title "Not built yet", one muted line), which is also why the `EmptyState` title became an `h2` (finding 21). DESIGN.md §4 records the empty state and §5 the shells' place.

Not proved this way, and said plainly: findings 11–13, 15, 16 and 27 are still findings from reading and token arithmetic only — no reproduction was written, because they need app views another worker is editing this round or a docs decision. The contrast numbers for finding 15 come from the same token maths as fix 1, but no test pins it.

## Fixed in the third pass, with the reproduction

Run from `web/workspace`; `pnpm typecheck` stays clean. Across the three test files the same command changed from `14 failed | 36 passed` to `50 passed`:

```bash
pnpm vitest run test/ui-review.test.tsx test/primitives.test.tsx test/conversation-ux.test.tsx
```

The four medium findings of this pass (14, 17, 18, 19) and the six low ones (22–26, 28) each have a row with the command and the before/after; nothing is listed as fixed without a reproduction.

| Finding | Check | Before | After |
|---|---|---|---|
| 14 | `pnpm vitest run test/ui-review.test.tsx -t "every radius"` | `expected [ Array(7) ] to include 'rounded-lg'` | `1 passed` |
| 17 | `pnpm vitest run test/ui-review.test.tsx -t "uses one documented variant"` | `4 failed / 3 passed`; `expected … to include 'ui-btn-secondary'`, `'ui-btn-primary'`, `'ui-btn-ghost'` | `7 passed` |
| 18 | `pnpm vitest run test/ui-review.test.tsx -t "empty"` | `1 failed / 1 passed`; `Unable to find role="heading" and name "No apps are turned on yet"` | `2 passed` |
| 19 | `pnpm vitest run test/ui-review.test.tsx -t "ErrorNotice"` | `2 failed`; `Unable to find role="alert"` | `2 passed` |
| 22 | `pnpm vitest run test/ui-review.test.tsx -t "focus target headings"` | `expected … to not include 'outline-none'` | `1 passed` |
| 23 | `pnpm vitest run test/primitives.test.tsx -t "segmented indicator"` | `expected … to not include 'transition-all'` | `1 passed` |
| 24 | `pnpm vitest run test/primitives.test.tsx -t "stub notice border"` | `expected … to include 'border-warning'` | `1 passed` |
| 25 | `pnpm vitest run test/ui-review.test.tsx -t "4 px grid"` | `expected [ 'gap-1.5', 'px-2.5', 'px-3.5', 'py-1.5', 'py-2.5' ] to deeply equal []` | `1 passed` |
| 26 | `pnpm vitest run test/ui-review.test.tsx -t "one underline implementation"` | `expected [ 5 after:* classes ] to deeply equal [ 7 after:* classes ]` | `1 passed` |
| 28 | `pnpm vitest run test/conversation-ux.test.tsx -t "agent mark is decorative"` | `expected 'Loft' to be ''` | `1 passed` |

The tests assert rendered class contracts: which radius tier resolved, which `ui-btn-*` variant an action carries, that the empty state is the shared `EmptyState` and the failure is a `role="alert"` `ErrorNotice`, that a focused heading does not suppress the shared ring, that the segmented indicator names only the properties it moves, that the stub-notice border uses the governed token, that no touched surface renders a 6/10/14 px padding or gap, and that the task and pane tabs share the same underline classes. The harness cannot compute styles, so the focus-ring test pins the absence of `outline-none` rather than measuring the ring, and the motion test pins the transition class contract rather than a frame.

## Fixed in the fourth pass, with the reproduction

The accessibility batch, findings 4 to 10. Each one started as a test that read the rendered DOM or the token values, failed on the tree before the fix, and is kept.

Run from `web/workspace`; `pnpm typecheck` stays clean.

| Finding | Check | Before | After |
|---|---|---|---|
| 4 | `pnpm vitest run test/a11y-contrast.test.tsx -t "highlight"` | `3 failed | 1 passed`; `the rail's secondary line uses ink-subtle on hover, light: expected 4.268078220569162 to be greater than or equal to 4.5` (and the same for the skill description and the delivered file's kind; the passing test is the token fact) | `4 passed` |
| 7 | `pnpm vitest run test/a11y-headings.test.tsx -t "page heading"` | `3 failed`; `h1 headings [{"level":1,"text":"Q3 sales summary"},{"level":1,"text":"What should we work on?"}]` | `3 passed` |
| 8 | `pnpm vitest run test/a11y-headings.test.tsx -t "heading"` | `6 failed`; `expected [ { level: 3, text: 'Report' }, … ] to deeply equal [ { level: 2, text: 'Report' }, … ]`, `expected 3 to be less than or equal to 2` | `6 passed` |
| 5 | `pnpm vitest run test/a11y-keyboard.test.tsx -t "radio group"` | `1 failed`; `Unable to find an accessible element with the role "radiogroup" and name "Answer choices"` | `1 passed` |
| 9 | `pnpm vitest run test/a11y-keyboard.test.tsx -t "close control"` | `1 failed`; `expected <button …> to be <button …>` (the close button was `tabindex="-1"`, so it was not in the tabbable sequence) and 20 px | `1 passed` |
| 10 | `pnpm vitest run test/a11y-keyboard.test.tsx -t "focus"` | `2 failed`; `expected <body><div>…</div></body> to be <button data-slot="button" …>` on the fold and on the minimise | `2 passed` |
| 6 | `pnpm vitest run test/a11y-announcements.test.tsx` | `5 failed`; `Unable to find an accessible element with the role "status"` in the connectors, sign-in, `Copied`, file-copy and upload tests | `5 passed` |

The contrast tests reuse the OKLCH conversion in [theme.test.ts](../../web/workspace/test/theme.test.ts), now shared through [test/tokens.ts](../../web/workspace/test/tokens.ts), and resolve the `text-*` class the rendered element actually carries to a token before measuring it on the `hover` fill: the rail's secondary line, a skill's description and a delivered file's kind. The heading tests read `role="heading"` and assert one `h1` for Welcome, Settings and Connectors, none for an open task, and no skipped level in a turn's headings. The keyboard tests read `role="radiogroup"`/`role="radio"`, walk the tab strip's tabbable buttons in order, and read `document.activeElement` after `Escape`, `Show`, `Minimize question` and `Expand question`. The radio group is `@ui-sdk/solid/radio` with `value`/`onValueChange`, so the tab stop and the arrow keys are the component's, not ours. The announcement tests read every `role="status"` region, assert `aria-live="polite"`, assert that none holds text at first paint, and then drive a connector state, a sign-in state, a copy, a failed copy and an upload and read the sentence that arrives. `LiveStatus` empties the region while the value still equals the one it mounted with, so a state that returns to its opening word is not repeated; the failure states are already `role="alert"`.

Not proved this way, and worth saying: jsdom has no layout, so no test paints the focus ring that finding 9's 24 px close control shows, no test drives a screen reader to hear the polite regions, and no real browser in Light or Dark was started for this pass. The assertions are the rendered DOM, the resolved token maths and `document.activeElement`.

## Fixed in `web/shared`, first pass

All three are called out in DESIGN.md §4 under *Selects*.

1. **A select trigger is named by the label it points at** (`web/shared/src/ui/select.tsx:29`). `SelectTrigger` carried an `aria-labelledby` from ui-sdk that pointed at an element nobody rendered, so the reference resolved to nothing and the name fell back to a duplicated `aria-label`. `ChoiceSelect` now renders `<SelectLabel class="sr-only">`, and the trigger drops its `aria-label`. Test: *a select trigger is named by the label it points at* in [primitives.test.tsx](../../web/workspace/test/primitives.test.tsx).
2. **Row descriptions read on the highlighted fill** (`web/shared/src/ui/menu.tsx:41`, `web/shared/src/ui/select.tsx:49`). Descriptions were `text-ink-subtle`, which is 4.27:1 on the `hover` fill the row shows when highlighted, under the 4.5:1 body target and against the token table's role for secondary descriptions. They are now `text-ink-muted` (6.28:1 Light, 7.03:1 Dark). Tests: *a select description reads on the highlighted fill*, *an action menu description reads on the highlighted fill*.
3. **Menu and select rows keep the shared focus ring** (`web/shared/src/ui/menu.tsx:35`, `web/shared/src/ui/select.tsx:44`). Both rows set `outline-none`, leaving `data-highlighted:bg-hover` as the only focus indicator: 1.09:1 against the panel in both modes, well under the 3:1 a focus indicator needs. With `outline-none` gone, the single `:focus-visible` rule in `theme.css:106` (accent, 6.17:1 Light) is the ring. Tests: *a select row keeps the shared focus ring*, *an action menu row keeps the shared focus ring*.

Each of the five tests fails on the shared code as it was (`git stash` of `web/shared` → 5 failed) and passes after. They assert the rendered class contract and the resolved label reference; the harness cannot compute styles, so the focus-ring test pins that the row does not suppress the shared ring rather than measuring it.

## What is already right

Do not redo these.

- **Tokens only.** No hex, `rgb()`, `hsl()` or `oklch()` outside `web/shared/src/theme/`, and no Tailwind palette classes anywhere in the three apps.
- **Two shadows.** `--shadow-pop` and `--shadow-segmented` are the only shadows used, on top-layer content and the segmented pill.
- **Radii, mostly.** Every radius in `web/shared` is `rounded-full`, `rounded-xl` or `rounded-lg`; the drift is in app code (finding 14).
- **Reduced motion.** Every `animate-spin` and `animate-pulse` carries `motion-reduce:animate-none`; every transform or layout transition in `web/shared` carries `motion-reduce:transition-none`; `.ui-button-frame::before` disables its press-inset under the query. The right pane animates only while `data-animating` is set (`web/workspace/src/views/split.tsx:29`), so nothing flashes on first paint.
- **Popups are ui-sdk's.** Menus, selects, popovers, tooltips, tabs, the segmented control, the collapsible and the resizable handle all come from `@ui-sdk/solid`, so `Escape`, focus return to the trigger and arrow-key navigation are inherited rather than re-implemented. No hand-rolled `role="menu"`, `dialog`, `tablist`, `listbox` or `radiogroup` exists.
- **Named icon controls.** Every icon-only control goes through `IconButton`, which sets `aria-label` from `label` and shows the same text as a tooltip; the agent snapshot test (`web/workspace/test/agent.test.tsx`) asserts that every control on the page has a name and that no two names collide.
- **Disabled icon buttons.** `IconButton` uses `aria-disabled` plus a guarded `onClick`, so a disabled Send stays reachable by keyboard and its tooltip still opens.
- **Errors.** `ErrorNotice` is the neutral card DESIGN.md describes: `role="alert"`, `border-line`, `bg-raised`, small `text-danger` icon, collapsible monospace details, no red banner.
- **One focus rule.** `theme.css:106` owns `:focus-visible` for the whole system; only the two menu surfaces suppressed it (fixed).
- **Contrast pairs that do hold.** `ink`, `ink-muted`, `accent`/`on-accent` (5.99:1 Light, 6.93:1 Dark), `danger`/`on-accent`, `accent-soft`/`accent-ink`, and the three `*-soft`/state pairs all pass 4.5:1 in both modes; `accent` on every surface passes 3:1 as a ring. The only pair below target is `ink-subtle` on `hover`/`chip` (4.27:1 and 4.40:1, Light), which is why no row that fills with `hover` uses it (finding 4).
- **Scroll and time.** `useStickToBottom` checks `prefers-reduced-motion` before scrolling smoothly; `useNow`, `useTimeout` and `useWindowEvent` all clean up.
- **Text entry.** `Enter` sends only when `!event.isComposing`, `Shift+Enter` keeps the newline, and the composer never blocks typing while a turn runs.

## Doc mismatches closed

- **`docs/design-rules/README.md` *Status*.** It now says `web/workspace`, `web/portal` and `web/admin` are built packages, and that the admin shell has five built pages with no rail row disabled. That matches `web/admin/src/shell.tsx`, where all five destinations are links with no disabled state, and `web/admin/test/shell.test.tsx`, which asserts five rail routes and routes Models & budgets, Egress and Activity.
- **`loftbox-design-system.md` *EmptyState*.** The row said "action slot"; `web/shared/src/ui/empty-state.tsx` takes `{ icon, title, children? }` and renders an icon tile, an `h2`, and one muted line. The row now says that, and no caller passes an action.
- **`token-decision-table.md` *motion tokens*.** It now lists `--motion-ease-move` as `cubic-bezier(0.4, 0, 0.2, 1)`, matching `theme.css` and the two `ease-(--motion-ease-move)` uses in `web/shared/src/ui/split.tsx`.
- **`DESIGN.md` §2 *control-edge rule*.** It now agrees with `theme.css` and needs no text change: `line-strong` is `oklch(0.585 0.009 255)` / `oklch(0.582 0.009 260)` and `line-focus` is `oklch(0.52 0.012 255)` / `oklch(0.655 0.012 260)`. `web/workspace/test/theme.test.ts` reads both values and pins `line-strong` and `line-focus` at or above 3:1 on all seven layers in both modes, and `line-focus` stronger than `line-strong` on `raised`.

## Remaining, for the queue

Medium, in the order they cost the most:

| # | Where it would change | Finding |
|---|---|---|
| 11 | shared sizes, `views/conversation.tsx`, `views/main-tabs.tsx`, `views/connectors.tsx` | 20–28 px touch targets; the 44 px rule only covers the collapsed approval row. |
| 12 | `views/conversation.tsx` | Two touch-invisible affordances without `[@media(hover:none)]`. |
| 13 | fifteen call sites across `views/` | Controls rebuilt from `ui-button-frame ui-btn-*` instead of `Button`/`IconButton`. |
| 15 | `views/conversation.tsx` | `text-accent` on `accent-soft` where the table pairs `accent-ink`. |
| 16 | `views/connectors.tsx`, `views/cards.tsx`, `views/sidebar.tsx`, `views/settings.tsx` | One state rendered four ways. |

The remaining call sites named in 17, 18 and 19 stay with the a11y batch on `views/conversation.tsx`, `views/cards.tsx` and `views/sidebar.tsx`.

Low, still open: 27 ("You're using the desktop" vs "You're in control.").
