# Token Decision Table

Canonical numeric values live in [web/shared/src/theme/theme.css](../../web/shared/src/theme/theme.css). This table documents each semantic token's exact Light/Dark value, approved UI role, foreground/background pairings, and forbidden usage.

---

## Color Tokens

| Token (`--color-*`) | Light (`@theme`) | Dark (`prefers-color-scheme: dark)`) | Role & Approved Uses | Forbidden Uses |
| --- | --- | --- | --- | --- |
| `canvas` | `oklch(0.98 0.003 255)` | `oklch(0.165 0.005 260)` | Outer viewport backdrop and inverse text on `bg-ink` tooltips | Elevated cards or interactive hover fills |
| `surface` | `oklch(1 0 0)` | `oklch(0.195 0.006 260)` | Primary reading column and side-pane reading surface | Structural dividers or disabled text |
| `sunken` | `oklch(0.958 0.004 255)` | `oklch(0.148 0.005 260)` | Sidebar background, recessed code/terminal/diff blocks, attachment chips | Primary reading background or primary CTA |
| `raised` | `oklch(1 0 0)` | `oklch(0.232 0.007 260)` | Composer, user message bubbles, cards, approval panel, `ErrorNotice`, secondary buttons, segmented pill, popups | Full-window page background |
| `chip` | `oklch(0.938 0.006 255)` | `oklch(0.258 0.008 260)` | Default neutral `Badge` and `subtle` button rest fill | Primary action buttons or page backdrop |
| `hover` | `oklch(0.928 0.006 255)` | `oklch(0.275 0.008 260)` | Hover/active row fill, button swap-color hover (`secondary`/`subtle`/`ghost`), menu highlight | Borders or text foregrounds |
| `pressed` | `oklch(0.896 0.008 255)` | `oklch(0.312 0.009 260)` | Active press swap-color fill for `secondary`, `subtle`, and `ghost` buttons | Resting surfaces |
| `segmented-track` | `oklch(0.21 0.012 255 / 0.06)` | `oklch(0 0 0 / 0.28)` | Borderless pill track behind `SegmentedControl` | General containers or cards |
| `line` | `oklch(0.9 0.006 255)` | `oklch(0.285 0.008 260)` | 1 px structural dividers between panes, headers, rows, cards, and popovers. A hairline by intent: exempt from the 3:1 control-edge rule, and pinned under 2:1 | Interactive control borders that need 3:1 edge contrast |
| `line-strong` | `oklch(0.585 0.009 255)` | `oklch(0.582 0.009 260)` | Interactive control outlines (`secondary` buttons, composer box, approval card, pane edge). Reaches 3:1 against every layer background: worst pair 3.07:1 Light (`pressed`) and 3.08:1 Dark (`pressed`) | Page-level divider hairlines |
| `line-focus` | `oklch(0.52 0.012 255)` | `oklch(0.655 0.012 260)` | Neutral `focus-within` border on chat composer box, one visible step stronger than `line-strong`: worst pair 4.03:1 Light and 4.12:1 Dark | Keyboard `:focus-visible` outlines |
| `ink` | `oklch(0.21 0.012 255)` | `oklch(0.94 0.005 260)` | Primary text, headings, active tabs/nav labels, active tab underline, tooltip fill (`bg-ink text-canvas`) | Muted captions or backgrounds other than tooltips/tab underlines |
| `ink-muted` | `oklch(0.44 0.012 255)` | `oklch(0.765 0.008 260)` | Secondary descriptions, inactive tabs, sidebar idle labels, default icon color | Primary headings |
| `ink-subtle` | `oklch(0.53 0.01 255)` | `oklch(0.665 0.01 260)` | Timestamps, section headers, usage readouts, placeholders, disabled hints | Body copy (keep >= 4.5:1 on `surface` and `sunken`) |
| `accent` | `oklch(0.5 0.165 262)` | `oklch(0.69 0.135 262)` | Primary CTA fill (`on-accent` text), focus-visible ring, `caret-accent`, active spinners/dots | Decorative icons or secondary cancel buttons |
| `accent-hover` | `oklch(0.455 0.165 262)` | `oklch(0.735 0.125 262)` | Swap-color hover state for `primary` buttons only | Static fills |
| `accent-pressed` | `oklch(0.415 0.16 262)` | `oklch(0.775 0.115 262)` | Swap-color pressed state for `primary` buttons only | Static fills |
| `on-accent` | `oklch(0.99 0.004 262)` | `oklch(0.16 0.02 262)` | Text/icons on `accent` or `danger` fills | Text on `surface`, `raised`, or `sunken` |
| `accent-soft` | `oklch(0.95 0.028 262)` | `oklch(0.295 0.058 262)` | Highlighted file row, deliverable/approval icon tile, accent badge fill | Text color |
| `accent-ink` | `oklch(0.42 0.16 262)` | `oklch(0.83 0.09 262)` | Text and icons sitting on `accent-soft` fills | Text on `accent` |
| `success` | `oklch(0.49 0.125 155)` | `oklch(0.74 0.13 155)` | Completed checks, diff additions (`+`), unread-done dot, `Workspace ready` dot | Primary action buttons |
| `success-soft` | `oklch(0.95 0.036 155)` | `oklch(0.285 0.05 155)` | Soft tint behind `text-success` badges | Error or warning states |
| `warning` | `oklch(0.51 0.125 65)` | `oklch(0.8 0.12 80)` | *Needs you*, desktop takeover notice, starting/queued VM state, prototype badge text | Irreversible errors or destructive buttons |
| `warning-soft` | `oklch(0.96 0.045 80)` | `oklch(0.305 0.05 80)` | Soft tint behind `text-warning` (takeover bar, `StubNotice` trigger, warning badges) | Normal/idle UI surfaces |
| `danger` | `oklch(0.52 0.19 27)` | `oklch(0.715 0.16 27)` | `ErrorNotice` icon, failed tool icons, diff removals (`-`), destructive CTA fill | Cancel/Dismiss/Close buttons |
| `danger-hover` | `oklch(0.475 0.19 27)` | `oklch(0.755 0.15 27)` | Swap-color hover state for `danger` buttons only | Static fills |
| `danger-pressed` | `oklch(0.435 0.185 27)` | `oklch(0.79 0.14 27)` | Swap-color pressed state for `danger` buttons only | Static fills |
| `danger-soft` | `oklch(0.955 0.03 27)` | `oklch(0.305 0.058 27)` | Soft tint behind `text-danger` status badges | Large error banners (use `ErrorNotice` on `raised`) |
| `scrim` | `oklch(0.18 0.01 255 / 0.35)` | `oklch(0 0 0 / 0.5)` | Modal backdrop behind dialogs and sheets | Inline card surfaces |

---

## Typography, Motion & Shadow Tokens

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--font-sans` | `ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif` | Same | Default UI and prose font |
| `--font-mono` | `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace` | Same | Code, paths, diffs, terminal, stub IDs |
| `--shadow-pop` | `0 1px 2px oklch(0.2 0.01 255 / 0.06), 0 8px 24px oklch(0.2 0.01 255 / 0.12)` | `0 1px 2px oklch(0 0 0 / 0.3), 0 8px 24px oklch(0 0 0 / 0.45)` | Top-layer popovers, menus, selects, tooltips |
| `--shadow-segmented` | `0 1px 2px oklch(0.2 0.01 255 / 0.08), 0 0.5px 1px oklch(0.2 0.01 255 / 0.04)` | `0 1px 2px oklch(0 0 0 / 0.32), 0 0.5px 1px oklch(0 0 0 / 0.2)` | Scoped elevation for the active `SegmentedControlIndicator` pill |
| `--motion-instant` | `100ms` | Same | Button press-inset feedback and popup opacity transitions |
| `--motion-fast` | `150ms` | Same | Button hover/active color swaps and disclosure chevron rotation |
| `--motion-base` | `200ms` | Same | Panel transitions |
| `--motion-ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | Same | Easing curve for press-inset feedback |
| `--motion-ease-move` | `cubic-bezier(0.4, 0, 0.2, 1)` | Same | Panel slide easing for `SplitView` and the right-pane `flex-basis` transition |

---

## Enforcement Rules

1. **Initial palette reset:** `--color-*: initial;` in [theme.css](../../web/shared/src/theme/theme.css) removes Tailwind's default palette so only tokens above generate utility classes.
2. **Paired contrast rule:** Always pair `accent` + `on-accent`, `danger` + `on-accent`, `accent-soft` + `accent-ink`, `warning-soft` + `warning`, `danger-soft` + `danger`, `success-soft` + `success`, `chip` + `ink`/`ink-muted`, and `ink` + `canvas`/`surface`/`sunken`/`raised`.
3. **Static lint (`loftbox-guard/no-raw-colors`):** Bans raw `#hex`, `rgb()`, `hsl()`, and `oklch()` strings outside `web/shared/src/theme/`. Per `PRODUCT.md` §13.3, this rule will also cover CSS files, Tailwind default palette classes, and arbitrary values.
4. **Control-edge contrast:** `line-strong` and `line-focus` MUST reach 3:1 against every layer background defined above (`canvas`, `surface`, `sunken`, `raised`, `chip`, `hover`, `pressed`) in both modes, and `line-focus` MUST stay at least one visible step stronger than `line-strong` on `raised`. `line` stays a structural hairline and is exempt. [web/workspace/test/theme.test.ts](../../web/workspace/test/theme.test.ts) reads the values out of `theme.css`, converts them, and pins all three claims.
