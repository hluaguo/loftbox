# Token Decision Table

Canonical numeric values live in [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css). This table documents each semantic token's exact Light/Dark value, approved UI role, foreground/background pairings, and forbidden usage.

---

## Color Tokens

| Token (`--color-*`) | Light (`@theme`) | Dark (`prefers-color-scheme: dark`) | Role & Approved Uses | Forbidden Uses |
| --- | --- | --- | --- | --- |
| `canvas` | `oklch(0.968 0.002 262)` | `oklch(0.158 0.002 262)` | Window frame, the rail, and inverse text on `bg-ink` tooltips | Elevated cards or interactive hover fills |
| `surface` | `oklch(1 0 0)` | `oklch(0.192 0.003 262)` | Primary reading column and side-pane reading surface | Structural dividers or disabled text |
| `sunken` | `oklch(0.974 0.002 262)` | `oklch(0.172 0.003 262)` | Recessed code/terminal/diff blocks, the composer tray | Primary reading background or primary CTA |
| `raised` | `oklch(1 0 0)` | `oklch(0.222 0.003 262)` | Composer, decision cards, `ErrorNotice`, secondary buttons, segmented pill, popups | Full-window page background |
| `chip` | `oklch(0.953 0.003 262)` | `oklch(0.248 0.004 262)` | Default neutral `Badge`, `subtle` button rest fill, user message bubbles, file tags and chips | Primary action buttons or page backdrop |
| `hover` | `oklch(0.94 0.003 262)` | `oklch(0.258 0.004 262)` | Hover/active row fill, button swap-color hover (`secondary`/`subtle`/`ghost`), menu highlight | Borders or text foregrounds |
| `pressed` | `oklch(0.912 0.004 262)` | `oklch(0.295 0.005 262)` | Active press swap-color fill for `secondary`, `subtle`, and `ghost` buttons | Resting surfaces |
| `segmented-track` | `oklch(0.21 0.012 255 / 0.06)` | `oklch(0 0 0 / 0.28)` | Borderless pill track behind `SegmentedControl` | General containers or cards |
| `line` | `oklch(0.918 0.003 262)` | `oklch(0.258 0.004 262)` | 1 px structural dividers between panes, headers, rows, cards, and popovers. A hairline by intent: exempt from the 3:1 control-edge rule, and pinned under 2:1 | Interactive control borders that need 3:1 edge contrast |
| `edge` | `oklch(0.872 0.004 262)` | `oklch(0.318 0.005 262)` | Outline of a control or card that its fill, label or placeholder identifies: secondary buttons, composer, decision cards, popups | Controls that are only an outline |
| `edge-focus` | `oklch(0.72 0.006 262)` | `oklch(0.43 0.007 262)` | Composer border while it holds focus (the caret is the focus indicator); the resize grip | Keyboard `:focus-visible` outlines |
| `line-strong` | `oklch(0.585 0.009 262)` | `oklch(0.582 0.009 262)` | Edge of a control that is only an outline (admin inputs, checkboxes). Reaches 3:1 against every layer background, pinned by `theme.test.ts` | Page-level divider hairlines |
| `line-focus` | `oklch(0.52 0.012 262)` | `oklch(0.655 0.012 262)` | Focused edge of an outline-only control, one visible step stronger than `line-strong` | Keyboard `:focus-visible` outlines |
| `ink` | `oklch(0.235 0.006 262)` | `oklch(0.935 0.003 262)` | Primary text, headings, active tabs/nav labels, tooltip fill (`bg-ink text-canvas`) | Muted captions or backgrounds other than tooltips/tab underlines |
| `ink-muted` | `oklch(0.45 0.008 262)` | `oklch(0.745 0.006 262)` | Secondary descriptions, inactive tabs, sidebar idle labels, default icon color | Primary headings |
| `ink-subtle` | `oklch(0.53 0.008 262)` | `oklch(0.66 0.008 262)` | Timestamps, section headers, usage readouts, placeholders, disabled hints | Body copy (keep >= 4.5:1 on `surface` and `sunken`) |
| `accent` | `oklch(0.5 0.165 262)` | `oklch(0.69 0.135 262)` | Primary CTA fill (`on-accent` text), focus-visible ring, `caret-accent`, active spinners/dots | Decorative icons or secondary cancel buttons |
| `accent-hover` | `oklch(0.455 0.165 262)` | `oklch(0.735 0.125 262)` | Swap-color hover state for `primary` buttons only | Static fills |
| `accent-pressed` | `oklch(0.415 0.16 262)` | `oklch(0.775 0.115 262)` | Swap-color pressed state for `primary` buttons only | Static fills |
| `on-accent` | `oklch(0.99 0.004 262)` | `oklch(0.16 0.02 262)` | Text/icons on `accent` or `danger` fills | Text on `surface`, `raised`, or `sunken` |
| `accent-soft` | `oklch(0.95 0.028 262)` | `oklch(0.295 0.058 262)` | Highlighted file row, skill chip, accent badge fill | Text color |
| `accent-ink` | `oklch(0.42 0.16 262)` | `oklch(0.83 0.09 262)` | Text and icons sitting on `accent-soft` fills | Text on `accent` |
| `success` | `oklch(0.49 0.125 155)` | `oklch(0.74 0.13 155)` | Completed checks, diff additions (`+`), unread-done dot, `Workspace ready` dot | Primary action buttons |
| `success-soft` | `oklch(0.95 0.036 155)` | `oklch(0.285 0.05 155)` | Soft tint behind `text-success` badges | Error or warning states |
| `warning` | `oklch(0.51 0.125 65)` | `oklch(0.8 0.12 80)` | *Needs you*, desktop takeover notice, starting/queued VM state | Irreversible errors or destructive buttons |
| `warning-soft` | `oklch(0.96 0.045 80)` | `oklch(0.305 0.05 80)` | Soft tint behind `text-warning` (takeover bar, warning badges) | Normal/idle UI surfaces |
| `danger` | `oklch(0.52 0.19 27)` | `oklch(0.715 0.16 27)` | `ErrorNotice` icon, failed tool icons, diff removals (`-`), destructive CTA fill | Cancel/Dismiss/Close buttons |
| `danger-hover` | `oklch(0.475 0.19 27)` | `oklch(0.755 0.15 27)` | Swap-color hover state for `danger` buttons only | Static fills |
| `danger-pressed` | `oklch(0.435 0.185 27)` | `oklch(0.79 0.14 27)` | Swap-color pressed state for `danger` buttons only | Static fills |
| `danger-soft` | `oklch(0.955 0.03 27)` | `oklch(0.305 0.058 27)` | Soft tint behind `text-danger` status badges | Large error banners (use `ErrorNotice` on `raised`) |
| `scrim` | `oklch(0.18 0.01 255 / 0.35)` | `oklch(0 0 0 / 0.5)` | Modal backdrop behind dialogs and sheets | Inline card surfaces |

---

## Typography, Motion & Shadow Tokens

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--font-sans` | `"Inter Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif` | Same | Default UI and prose font |
| `--font-mono` | `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace` | Same | Code, paths, diffs, terminal |
| `--shadow-pop` | `0 1px 2px oklch(0.2 0.01 255 / 0.06), 0 8px 24px oklch(0.2 0.01 255 / 0.12)` | `0 1px 2px oklch(0 0 0 / 0.3), 0 8px 24px oklch(0 0 0 / 0.45)` | Top-layer popovers, menus, selects, tooltips |
| `--shadow-card` | `0 1px 2px oklch(0.2 0.01 262 / 0.04), 0 4px 16px oklch(0.2 0.01 262 / 0.04)` | `0 1px 2px oklch(0 0 0 / 0.2), 0 4px 16px oklch(0 0 0 / 0.16)` | The composer and cards that wait for a decision |
| `--shadow-segmented` | `0 1px 2px oklch(0.2 0.01 255 / 0.08), 0 0.5px 1px oklch(0.2 0.01 255 / 0.04)` | `0 1px 2px oklch(0 0 0 / 0.32), 0 0.5px 1px oklch(0 0 0 / 0.2)` | Scoped elevation for the active `SegmentedControlIndicator` pill |
| `--motion-instant` | `100ms` | Same | Button press-inset feedback, popup exits, tooltips, icon pops and entrances |
| `--motion-fast` | `150ms` | Same | Button hover/active color swaps, disclosure chevron rotation, popup entrances, select chevron turn |
| `--motion-base` | `200ms` | Same | Collapsible panels, tab indicator slide, right-pane `flex-basis`, dialog scrim |
| `--motion-slow` | `240ms` | Same | Dialog drawer/sheet edge slide |
| `--motion-ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | Same | Easing curve for press-inset feedback and opacities |
| `--motion-ease-move` | `cubic-bezier(0.4, 0, 0.2, 1)` | Same | Panel slide easing for `SplitView` and the right-pane `flex-basis` transition |
| `--motion-ease-spring` | `cubic-bezier(0.22, 1, 0.36, 1)` | Same | Entrances, collapses and the tab-indicator slide: fast leave, soft arrival, no overshoot |

---

## Governed Motion Classes

Every class below lives in [theme.css](../../web/shared/src/theme/theme.css) `@layer components`, animates only existing tokens, and carries its own `@media (prefers-reduced-motion: reduce)` fallback in the same file. A surface uses one of these instead of a local `transition-*`/`animate-*` on a top-layer part.

| Class | Applied by | Motion | Reduced motion |
| --- | --- | --- | --- |
| `.ui-popover-motion` | `MenuContent`, `SelectContent`; `PopoverContent` when its file is next touched | Fade plus `scale(0.97)` and a 4 px lean away from the anchor side, over `--motion-fast` / `--motion-ease-spring`; exits on `scale(0.98)` in `--motion-instant` | Transitions off, transform reset |
| `.ui-tooltip-motion` | `TooltipContent` | Fade plus `scale(0.96)` from `var(--transform-origin)` over `--motion-instant` | Transitions off, transform reset |
| `.ui-collapsible-panel` | Every `CollapsiblePanel` (`Disclosure`, `ErrorNotice`) | Height from `--collapsible-panel-height` and opacity together, `--motion-base` / `--motion-ease-spring`; `[hidden]` still hides | Transitions off, panel opens at its measured height |
| `.ui-dialog-backdrop` | Dialog scrim (designated; `app.tsx` keeps its own transitions until next touched) | Opacity over `--motion-base` / `--motion-ease-out` | Transitions off |
| `.ui-drawer-start`, `.ui-sheet-end` | Dialog drawer and sheet (designated, same condition) | Edge slide (`translateX` ±100%) plus opacity 0.4 over `--motion-slow` / `--motion-ease-spring`; `:dir(rtl)` flips the direction | Transitions off |
| `.ui-tab-indicator` | Shared `SlidingTabIndicator` for `PaneTabs` and `MainTabs` | `left` and `width` from `--active-tab-left` / `--active-tab-width` over `--motion-base` / `--motion-ease-spring`; no transition while `data-activation-direction="none"`, so the first placement never flashes | Transitions off |
| `.ui-icon-pop` | A check that replaces an icon | `scale(0.76)` → `1`, fade and 1.5 px blur over `--motion-fast` / `--motion-ease-spring` | Animation off, resting state |
| `.ui-enter` | `ErrorNotice` when it mounts; available for suggestions, floating pills, the find bar and queued rows | 4 px rise and fade over `--motion-fast` / `--motion-ease-out` | Animation off, resting state |
| `.ui-shimmer-text` | Waiting copy that needs one moving cue (defined, not yet placed on a surface) | `ink-muted`→`ink` gradient swept over 2.2 s | Animation off, solid `color: var(--color-ink)` |
| `.ui-hairline-beam` | A card that is still working (defined, not yet placed on a surface) | 2 px `accent` hairline swept across the top edge over 2.4 s | Animation off, static `accent` hairline |

---

## Enforcement Rules

1. **Initial palette reset:** `--color-*: initial;` in [theme.css](../../web/shared/src/theme/theme.css) removes Tailwind's default palette so only tokens above generate utility classes.
2. **Paired contrast rule:** Always pair `accent` + `on-accent`, `danger` + `on-accent`, `accent-soft` + `accent-ink`, `warning-soft` + `warning`, `danger-soft` + `danger`, `success-soft` + `success`, `chip` + `ink`/`ink-muted`, and `ink` + `canvas`/`surface`/`sunken`/`raised`.
3. **Static lint (`loftbox-guard/no-raw-colors`):** Bans raw `#hex` and CSS colour functions (`rgb()`, `hsl()`, `oklch()` and the rest) in TypeScript and JSX outside `web/shared/src/theme/`. It does not read CSS files. Tailwind's palette classes need no lint rule because rule 1 leaves them undefined.
4. **Control-edge contrast:** `line-strong` and `line-focus` MUST reach 3:1 against every layer background defined above (`canvas`, `surface`, `sunken`, `raised`, `chip`, `hover`, `pressed`) in both modes, and `line-focus` MUST stay at least one visible step stronger than `line-strong` on `raised`. `line` stays a structural hairline and is exempt. [web/workspace/test/theme.test.ts](../../web/workspace/test/theme.test.ts) reads the values out of `theme.css`, converts them, and pins all three claims.
5. **Motion stays in the theme:** every governed class above takes its duration and curve from a `--motion-*` token, uses `var(--color-*)` tokens only, and keeps its reduced-motion fallback in the same file. [web/workspace/test/primitives.test.tsx](../../web/workspace/test/primitives.test.tsx) reads `theme.css`, asserts each class and keyframe, asserts each one stops under `prefers-reduced-motion: reduce`, and asserts the governed block carries no raw colour value.
