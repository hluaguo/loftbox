# UI review, 2026-11

The design system as it is used, rather than as it is described: accessibility, keyboard and pointer behaviour, motion, drift from the tokens and radii in [DESIGN.md](DESIGN.md), and where the three apps disagree. Three defects in `web/shared` were fixed so every app inherits them; the rest are findings with the file each would touch.

## How this was checked

Paths of the form `views/<file>` below are `web/workspace/src/views/<file>`.

- Read `web/shared/src/ui/**`, [theme.css](../../web/shared/src/theme/theme.css), [effects.ts](../../web/shared/src/effects.ts), and every consumer in `web/workspace/src`, `web/portal/src` and `web/admin/src`.
- Contrast was computed from the OKLCH values in `theme.css` (OKLCH → sRGB → WCAG relative luminance), Light and Dark, for each documented pairing plus the pairs the code actually renders. No browser was started, so nothing here is measured from a screenshot.
- Not checked: a real browser at either colour scheme, the guest (`loftdev up`, `/status`, ACP, desktop, terminal), any screen reader, and the lint gates (`loftbox-vet`, `loft-oxlint`) — the host killed the first attempt for memory, so the rules that would catch raw colours and palette classes were applied by reading.

Severity: **high** blocks a documented requirement today, **medium** is a real defect with a workaround, **low** is drift or polish.

## Findings

| # | Area | Severity | Where | Finding | State |
|---|---|---|---|---|---|
| 1 | Contrast | high | `web/shared/src/theme/theme.css:18`, `:58` | `line-strong`, the token for "interactive control outlines", is 1.73:1 (Light) and 1.79:1 (Dark) against `raised`. Every `secondary` button, the composer box and the approval card therefore miss the ≥ 3:1 control-edge target in DESIGN.md §2. | Left: needs a token decision (darken `line-strong`, or restate the 3:1 rule as applying to text-bearing edges only) |
| 2 | Keyboard | high | `web/workspace/src/app.tsx:454`, `:479` | The right-pane sheet and the tasks drawer are hand-rolled overlays: `inert` while closed, `Escape` at `app.tsx:138`, but nothing traps focus while open, so Tab walks into the conversation behind the sheet. `@ui-sdk/solid/drawer` and `/dialog` ship the trap, the initial focus and the dismissal. | Left: `app.tsx` |
| 3 | Three apps | high | `web/portal/src/app.tsx:1-10`, `web/admin/src/app.tsx:1-10` | Portal and admin are shells that render one centred `h1` and use none of `web/shared/src/ui`; the primitives below are exercised by `web/workspace` alone until those two are built. What they do share is the theme and the `styles.css` prelude. | Left: those apps |
| 4 | Contrast | medium | `web/workspace/src/views/sidebar.tsx:68`, `views/tools-menu.tsx:71`, `views/conversation.tsx:246` | `ink-subtle` as secondary copy inside a row that highlights to `hover`: 4.27:1 in Light, under the 4.5:1 body target, and the token table gives that role to `ink-muted`. The same bug in `web/shared` was fixed (fix 1). | Fixed in shared; app rows left |
| 5 | ARIA | medium | `web/workspace/src/views/cards.tsx:344` | Question choices are a single-choice list marked with `aria-pressed` on plain buttons, so nothing announces the group or which option is chosen. `@ui-sdk/solid/radio` already ships the group. | Left: `cards.tsx` |
| 6 | Announcement | medium | `views/connectors.tsx:11-38`, `views/settings.tsx:63`, `views/conversation.tsx:424`, `views/conversation.tsx:849`, `views/file-preview.tsx:227` | Async state changes are silent: connector state words, the sign-in state line, `Copied`/`Couldn't copy`, the upload count. Only the connection banner (`app.tsx:330`, an `<output>`) and `ErrorNotice` (`role="alert"`) announce. | Left: those views |
| 7 | Headings | medium | `views/main-tabs.tsx:40` with `views/conversation.tsx:1077`, `views/settings.tsx:41`, `views/connectors.tsx:72` | Two `h1` on screen at once: the header's screen-reader-only task title plus the welcome heading, or the Settings/Connectors heading inside a panel. | Left: `main-tabs.tsx` and the two views |
| 8 | Headings | medium | `views/conversation.tsx:231`, `views/rich-text.tsx:60` | `h3` with no `h2` above it: the deliverables card title, and every Markdown heading (`#`, `##` and `###` all become `h3`). | Left: `conversation.tsx`, `rich-text.tsx` |
| 9 | Keyboard | medium | `views/main-tabs.tsx:62-66` | The file-tab close button is `tabindex={-1}`, 20 px, and `opacity-0` until hover: keyboard users cannot reach the one control that closes a tab (they need `Delete` on the tab). | Left: `main-tabs.tsx` |
| 10 | Focus | medium | `views/conversation.tsx:377-381`, `views/cards.tsx:326-332` | Folding an approval on `Escape` or minimising a question removes the element that had focus and nothing takes it: the collapsed row's `Show` (`conversation.tsx:340`) and `Expand question` (`cards.tsx:311`) are not focused. | Left: `conversation.tsx`, `cards.tsx` |
| 11 | Targets | medium | `views/conversation.tsx:862`, `:866`, `:149`, `:161`; `views/main-tabs.tsx:66`; `views/connectors.tsx:19`; `web/shared/src/ui/stub-notice.tsx:11` | Touch targets of 20–28 px with no coarse-pointer enlargement: Send, Stop, the chip remove buttons, the tab close, `Connect`, the stub notice. DESIGN.md asks for 44 px only for the collapsed approval row, so this is a rule gap as much as a code gap. | Left: shared sizes plus those views |
| 12 | Pointer | medium | `views/conversation.tsx:255`, `:1121` | `opacity-0` affordances with no `[@media(hover:none)]:opacity-100`: the deliverable download link and `Show other ideas` stay invisible on a touch screen (they are still tappable, blind). `side-pane.tsx:118` and `:126` do add the rule. | Left: `conversation.tsx` |
| 13 | Drift | medium | `web/workspace/src/views/activity.tsx:164`, `app.tsx:259`, `views/tools-menu.tsx:38`, `views/side-pane.tsx:268`, `views/sign-in.tsx:128`, `views/sidebar.tsx:83`, `:226`, `:235`, `:317`, `views/file-preview.tsx:241`, `views/conversation.tsx:255`, `:383`, `:397`, `:830`, `:1002` | Fifteen controls rebuild `ui-button-frame ui-btn-*` by hand instead of using `Button`/`IconButton`, with heights and text sizes retyped each time. A change to a variant in `theme.css` reaches these by accident, not by design. | Left: those views |
| 14 | Radii | medium | `views/main-tabs.tsx:59`, `:66`, `views/side-pane.tsx:229`, `:245`, `views/rich-text.tsx:45`, `views/connectors.tsx:83` | Radii outside the four governed tiers: `rounded` on the file type tag (the doc says `rounded-lg`), the tab close, both breadcrumb buttons and Markdown inline code (the doc says `rounded-md`), and `rounded-md` on the connector letter tile, which the doc limits to code spans. | Left: those views |
| 15 | Tokens | medium | `views/conversation.tsx:206`, `:767` | Skill chips paint `text-accent` on `bg-accent-soft`; the token table pairs `accent-soft` with `accent-ink`. It passes contrast (5.32:1 Light, 4.97:1 Dark) but ignores the pairing, so the chip does not match the deliverable tag beside it. | Left: `conversation.tsx` |
| 16 | Consistency | medium | `views/connectors.tsx:11-16`, `views/cards.tsx:163`, `views/sidebar.tsx:209`, `views/settings.tsx:63` | One state, four renderings: `✓ Connected` in words, a bare check icon, a `StatusDot` plus a word, and a plain word in the settings row. | Left: pick one `Badge`/`StatusDot` pattern per surface |
| 17 | Consistency | medium | `views/cards.tsx:187` vs `views/side-pane.tsx:41`; `views/conversation.tsx:898` vs `views/side-pane.tsx:41`; `views/cards.tsx:141` vs `views/connectors.tsx:19`; `views/file-preview.tsx:238` vs `views/conversation.tsx:255` and `views/side-pane.tsx:117` | The same action in different variants: `Take control` is primary in the card and secondary in the pane; `Hand back` is secondary in the banner (DESIGN.md §4 lists *Hand back* under primary) and primary in the pane; `Connect` is primary in the card and secondary on the Connectors page; `Download` is a secondary pill, a ghost icon and a bare link. | Left: those views |
| 18 | Consistency | medium | `views/side-pane.tsx:284`, `views/sidebar.tsx:341`, `views/connectors.tsx:79` | Three empty states: `EmptyState`, a bare `p`, and an empty `<ul>` with no state at all when the catalog is empty. | Left: those views |
| 19 | Consistency | medium | `views/conversation.tsx:533`, `views/side-pane.tsx:277` vs `views/file-preview.tsx:249`, `:275`, `:300`, `views/side-pane.tsx:376` | Two failure shapes: `ErrorNotice` for an error, `EmptyState` with an alert icon for a file that will not open, and a bare `p` for a dropped terminal. | Left: those views |
| 20 | Keyboard | low | `app.tsx:138-145` | The document `Escape` handler checks `defaultPrevented` only for the center view (`:143`); a component that consumed the key can still have the drawer or sheet closed by the same press. | Left: `app.tsx` |
| 21 | Headings | low | `web/shared/src/ui/empty-state.tsx:10` | The empty-state title is a `div`, so no empty pane has a heading to navigate to. | Left: shared, cosmetic once the states unify |
| 22 | Focus | low | `views/settings.tsx:41`, `views/connectors.tsx:72` | The focus target heading sets `outline-none`, so a keyboard user who opens Settings or Connectors gets no visible indication of where focus landed. | Left: those views |
| 23 | Motion | low | `web/shared/src/ui/segmented.tsx:36` | The sliding indicator uses `transition-all`, so it animates every property it inherits rather than the position and size it is documented to slide. It does disable itself under `prefers-reduced-motion`. | Left: shared, cosmetic |
| 24 | Tokens | low | `web/shared/src/ui/stub-notice.tsx:11` | `border-warning/35` is an opacity modifier the token table does not define, on the one control whose purpose is to be noticed. | Left: shared |
| 25 | Spacing | low | `web/shared/src/ui/button.tsx:22-24`, `badge.tsx:17-19`, `web/workspace/src/views/activity.tsx:36` and most rows | Off-grid spacing: `px-2.5`, `px-3.5`, `py-1.5`, `gap-2.5`, `size-[18px]`, `pt-3.5`. `h-9.5` on the `lg` segmented track is the documented 38 px, so it is exempt. | Left: shared |
| 26 | Structure | low | `views/tabs.tsx` equivalent in `views/main-tabs.tsx:13-14` | The underline tab is implemented twice: `web/shared/src/ui/tabs.tsx:37` and the app's `tabClass`. A style change to one misses the other. | Left: `main-tabs.tsx` |
| 27 | Copy | low | `views/conversation.tsx:895`, `views/cards.tsx:184`, `views/side-pane.tsx:36` | "You're using the desktop" appears in the banner and the card title, while the pane says "You're in control." DESIGN.md §7 gives the second wording as the term; the first is the §4 banner copy, so the two are both documented and should be reconciled. | Left: docs decision |
| 28 | Copy | low | `views/conversation.tsx:138` | The agent mark carries a screen-reader-only copy of the agent name on every turn, so a long task announces it once per turn. | Left: `conversation.tsx` |

Counts: 3 high, 16 medium, 9 low.

## Fixed in `web/shared`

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
- **Contrast pairs that do hold.** `ink`, `ink-muted`, `accent`/`on-accent` (5.99:1 Light, 6.93:1 Dark), `danger`/`on-accent`, `accent-soft`/`accent-ink`, and the three `*-soft`/state pairs all pass 4.5:1 in both modes; `accent` on every surface passes 3:1 as a ring. The only pair below target is `ink-subtle` on `hover`/`chip` (4.27:1 and 4.40:1, Light).
- **Scroll and time.** `useStickToBottom` checks `prefers-reduced-motion` before scrolling smoothly; `useNow`, `useTimeout` and `useWindowEvent` all clean up.
- **Text entry.** `Enter` sends only when `!event.isComposing`, `Shift+Enter` keeps the newline, and the composer never blocks typing while a turn runs.

## Doc mismatches left alone

- `docs/design-rules/README.md` *Status* says "Only `web/workspace` exists", but `web/portal` and `web/admin` are packages with shells and tests (finding 3).
- `loftbox-design-system.md` describes `EmptyState` as having "icon, title, and action slot"; the component has no action slot, and no caller wants one yet.
- `token-decision-table.md` omits `--motion-ease-move`, which `theme.css` defines and the split uses.
- `DESIGN.md` §2 and `theme.css` disagree about control-edge contrast; finding 1 needs the decision, not a rewrite of the rule.
