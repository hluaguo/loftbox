# Admin, sign-in and the agent card

What the two portal surfaces are and what the ACP sign-in card looks like. `PRODUCT.md` §3, §6 and §7.5 hold the behaviour; this page holds the look and the rules of response, plus the study behind the admin panel.

Status: `web/portal` and `web/admin` are built. The portal serves the sign-in page, the signed-out and failure lines, and the wake page. The admin app is its five-page shell: Tenants, Agents, Models & budgets, Egress and Activity, with no rail row disabled. The agent card lives in Settings → Agent accounts ([workspace-pane-and-extensions.md](workspace-pane-and-extensions.md#navigation-and-settings-2026-11-28)).

## The Bifrost study

Read at `maximhq/bifrost`, `ui/` (28 Nov 2026). It is an LLM gateway dashboard with far more surface than Loftbox needs, so the study is about anatomy, not scope.

**What it does well, and what we take:**

| Pattern | Where it is | What we take |
|---|---|---|
| One folder per area with the same shape | `ui/app/workspace/<area>/{page.tsx,views,dialogs,sheets,fragments}` | Every admin area is `views/` plus `dialogs/`, so a page is read the same way whichever page it is |
| Page anatomy | `providers/views/*`, `virtual-keys/views/*` | Header with the title and at most one primary action, then an optional summary strip, then filters, then the table. Nothing between the header and the table |
| Summary strip of facts, not prose | `components/metricStrip.tsx`, `components/factStrip.tsx` | One hairline-separated surface for a row of figures; `–` while pending and `N/A` when unavailable, never a rendered `0`; a fact with nothing behind it is dimmed and not clickable |
| Empty state as a first screen | `providers/views/providersEmptyState.tsx` | Full height, one thin icon, one short title, one sentence, two actions at most. Never a bare "No data" |
| Sidebar with grouped nav, account at the bottom | `components/ui/sidebar.tsx`, `components/navigation/navItems.tsx` | Grouped rows, one line each, the account and settings at the foot |
| Destructive work in a dialog with the object in the question | `components/budgetOverrideDialog.tsx` | `Delete <name>?` with the object named, `Delete` / `Keep` |

**What we leave:** RBAC, SCIM, plugins, prompt and skills repos, routing rules and their trees, per-page i18n, Monaco editors, a badge on every value, a command palette and a notification centre. Loftbox has five admin pages, one role, and no route trees.

## Admin panel (`web/admin`)

Served by the portal at `/admin/*`, gated on the admin session cookie, shell and assets from `webdist/admin` with `/assets/` shared between both portal apps. A signed-in non-admin who opens `/admin` or any page under it is redirected to `/admin/denied`, where the portal app says **This page is for workspace admins.** and **Please reach out to your admin if you need access.** with **Open your workspace**; a signed-out visitor still goes to `/login`. The admin APIs keep answering `403` to a non-admin. The APIs already exist: `/api/admin/tenants`, `/api/admin/agents`, `/api/admin/events`, `/api/admin/egress-audit`, and `/api/admin/gateway/*` for models, budgets and egress.

Five pages, fixed, in this order: **Tenants**, **Agents**, **Models & budgets**, **Egress**, **Activity**. The sidebar is the brand row, those five, and the footer with **Open workspace**, the signed-in admin and **Sign out**. **Open workspace** is the way back: it links to the portal root, which redirects a signed-in admin to their workspace, so the admin is never a dead end. No palette, no notifications, no per-tenant switcher: an admin sees every tenant on one list.

- **Tenants:** the table is name, provider, state dot with a word, slot, last seen, spend of budget. Suspend, resume, stop and delete live in the row's sheet, with delete confirmed in place. Opening a tenant shows a fact strip (VM, slot, spend, budget, last seen) and its actions; an agent's per-tenant overrides are listed on the Agents sheet.
- **Agents:** a row per installed agent, with its sign-in mode as one segmented control and its tenant policy as the row's sheet. Under the control, one muted sentence says what the mode means: **The workspace pays with its own key.** for `gateway`, **Each person signs in with their own account.** for `user`; the row's sheet repeats it. An agent's own policy is the default; a tenant row only appears once it differs.
- **Models & budgets:** entitled models, prices, names, hosted tools with prices, default budget and per-tenant overrides. A table with an inline edit per row, not a form per model. Every hosted tool the gateway knows is listed, so one without a price still has a row; the table is `web/admin/src/hosted-tools.ts`, mirroring `AllHostedTools` in `gateway/settings.go`. A price is removed in place under the row's confirmation, which names the model or tool and offers **Keep** then **Remove**; the page then renders whatever the gateway reports, so a built-in price keeps its row and a hosted tool returns to `No price`. The **Name** and **Description** cells are the same inline edit as the price — one cell, click to edit, Enter saves, Escape cancels, and the row's sheet still opens from the row's model cell or by pressing it, never from a cell being edited. An empty name reads **Uses the id**, because the id is the fallback rather than a name an admin gave the model, and an empty description reads **No description**; both save as empty and clear the label.
- **Egress:** the mode as one segmented control at the top, then the rule table. A new rule is one row added in place, not a dialog.
- **Activity:** one table with a kind filter (requests, egress, VM events) and a time range. Rows open a sheet with the raw record. The range is sent as `since` to the request log, egress audit and VM events endpoints and filtered there; **All time** sends no `since`.

Presentation, in the voice of [DESIGN.md §7](DESIGN.md#7-voice--microcopy):

- **Values first.** A row of figures needs no `Label:` prefixes; the column header or the fact's one-word label carries the meaning. Nothing says "Status:" next to a dot.
- **A state is a dot and a word**, in the row and in the sheet, never a coloured pill.
- **Numbers are right-aligned and tabular**; money is `$3.10 of $10` where both fit, otherwise spend alone with the budget in the sheet.
- **One sentence per empty state, one per error.** No subtitle under a page title.
- **A destructive control repeats the object**: `Suspend acme?`, `Delete acme and its data?`.

## Sign-in page (`web/portal`)

The portal origin's only public screen, at `/` with `?signedout=1` after sign-out and `?error=<code>` after a failed sign-in. It reads `/api/providers` and lists the configured providers; `/login?provider=<name>` starts the flow, and with one provider configured that row is the whole screen. The page fetches nothing else. `/login` and `/callback` send every failure to `/?error=<code>` instead of a plain-text body, so the page can name the reason and keep the provider rows.

| Code | Line on the page |
|---|---|
| `denied` | The identity provider refused the sign-in. |
| `provider` | The sign-in provider didn't answer. |
| `exchange` | Sign-in didn't finish at the identity provider. |
| `refused` | Your account isn't allowed to use this workspace. |
| `suspended` | Your workspace is suspended. |
| `busy` | Too many sign-ins are in progress; wait a minute. |
| `setup` | Your workspace couldn't be set up. |

- **Signed out:** one centred column, the product mark, one sentence ("Sign in to open your workspace."), then one row per provider: the provider's name with its first letter capitalised, its preset as a quiet second line only when more than one provider exists and the preset says something the name doesn't, and a chevron. The dev provider `dex` therefore reads **Dex**, not `dex`. No hero, no illustration, no marketing copy, no "Continue with" template repeated down the page.
- **Signing in:** the chosen row becomes `Signing in…` with the spinner, the others dim and stop accepting input, and the page hands off to `/login` without going to the workspace itself.
- **Signed in, workspace not ready:** the same column says what is happening (`Waking your workspace…`, `Starting your workspace…`) with the same spinner and no provider list. The page at `/wake` posts `/api/wake` once, polls `/api/workspace` about once a second, and leaves for `/` when the workspace reports running so the portal performs its own redirect. A failed start says `Your workspace didn't start.` once and offers **Try again**, which wakes it again. Polling stops when the page is left.
- **Signed out on purpose:** `You're signed out.` above the provider rows, once, and no toast.
- **Refused or suspended:** one sentence naming the reason an admin can act on (the table above), and the provider rows stay so the user can try another account.
- **Local sign-in is a provider.** `dex` (dev) or any local provider appears in the same list; there is no separate password form, because identity is `(issuer, sub)` (`PRODUCT.md` P6). Adding local accounts would be a product decision, not a layout one.

## Building blocks

Both portal apps are SolidJS on the same two layers the workspace uses: `@ui-sdk/solid` for behaviour and keyboard and focus and ARIA, and `web/shared` for the look. The installed ui-sdk docs are the API: read `node_modules/@ui-sdk/solid/docs/llms.txt` first (it resolves under `web/workspace/node_modules/` until each app has its own install), then the one component page a task needs. Nothing new is hand-rolled when a component exists, and no `role=` attribute is written by hand.

## Agent sign-in card (workspace)

The rule: show the provider's own sign-in step, not a form of ours.

- **Terminal methods** (Claude Code's `claude auth login`) already render the CLI's own screen in the embedded terminal. The row is a heading, one line of context, and that terminal at the row's full width. No second title, no repeated agent name, no per-line labels, no badge, no lock tile. The terminal keeps its own links, input line and failure notice.
- **Device-code methods** (Codex's `chat-gpt-device-code`) show what Codex shows: numbered steps, the URL as monospace text with **Copy**, the code in large tabular type with **Copy**, and one primary **Open link** action that opens the URL in a new tab, plus a ghost **Cancel**. The code and URL are the content; they are not wrapped in labelled fields, and the URL is not repeated behind an `Open <host>` label. **Copy** says **Copied** for two seconds, then returns, and does nothing when the clipboard is unavailable. After the answer the row says "Finish signing in on \<host\>. This page continues by itself."
- **Any other method** is one button, as before.
- **What stays ours:** the vault state (one muted sentence when a key is missing, "This browser doesn't have your \<Agent\> sign-in.", with **Sign in again** behind its confirmation) and the failure notice. A failed attempt shows the agent's own message in one notice (`authenticate codex: login timed out`), because that wording names the cause; the probe that verifies a credential reports only `ok: false` to the UI, and its error text stays in the journal.
- **No chrome around chrome:** the row sits in Settings → Agent accounts after the navigation change, so it drops the bordered card frame it needed above a conversation. It is a hairline-separated section row with the agent's label and state on the left and its methods on the right, below the label at small widths.

## Changes in this round

| Area | Change |
|---|---|
| `web/portal` | Built the sign-in page (mark, sentence, provider rows, signed-out and failure lines), the wake page with its polling and **Try again**, and the `/?error=<code>` redirects from `/login` and `/callback` |
| `web/admin` (new) | Vite app: the shell with five rail rows and **Sign out**, the Tenants table and sheet, the Agents table and overrides sheet; Models & budgets, Egress and Activity stay disabled |
| `web/admin/src/table.tsx` (new) | a semantic table built in the app: there is no shared table primitive, and rows open a sheet through the name cell and the row |
| `nix/packages/web-portal.nix`, `web-admin.nix` (new), `flake.nix` | build both and embed them into `internal/host/portal/webdist/{portal,admin}` |
| `web/workspace/src/views/sign-in.tsx` | the provider-shaped card above |
| `PRODUCT.md` §2.1, §6, §7.5 | what each surface does once it exists |
| `DESIGN.md` §5 | the admin and sign-in shells beside the workspace one |
| `web/admin/src/pages/models.tsx` (new) | Models & budgets: one table of the catalog with a price per million input and output edited in the cell, a defaults strip for the default budget and every hosted tool's price, a price removed in place under its confirmation, and a row's sheet of per-tenant entitlements, budgets and limits saved with `PATCH /keys/{tenant}` |
| `web/admin/src/pages/egress.tsx` (new) | Egress: the mode as one segmented control with one sentence below it, the rule table, a new rule added as a row in the table's foot, and removal asked in place with the host named |
| `web/admin/src/pages/activity.tsx` (new) | Activity: one table for the chosen kind (requests, egress, VM events) behind a kind filter and a time range sent as `since`, each row opening its raw record in a sheet |
| `web/admin/src/edit.tsx` (new) | `InlineAmount`: the value is a button, activation swaps in an input, Enter saves, Escape cancels, and a failed save keeps the old value with one line. `InlineRemove`: Keep then Remove under a question that names the price |
| `web/admin/src/hosted-tools.ts` (new) | the gateway's hosted-tool enum and labels in one table, so the defaults strip lists every tool with a price or `No price` |
| `web/admin/src/table.tsx` | an optional foot row for the in-place egress rule, and an open button only on the pages where a row opens a sheet |
| `web/admin/src/shell.tsx`, `app.tsx`, `http.ts` | the three rail rows route, and the gateway and activity APIs behind them, including price removal and the activity `since` |
| `web/admin/src/shell.tsx`, `web/admin/test/shell.test.tsx` | **Open workspace** in the sidebar footer, linking to the portal root, so the admin has a way back to the workspace |
| `web/portal/src/denied.tsx` (new), `internal/host/portal/server.go` | the admin gate sends a non-admin to `/admin/denied`, and the portal app renders the two sentences plus **Open your workspace**; a Go test pins the redirect and that an admin still gets the app |
| `web/admin/src/pages/agents.tsx` | one muted sentence per row and in the sheet saying what `gateway` and `user` sign-in mean |
| `web/portal/src/sign-in.tsx`, `web/portal/test/sign-in.test.tsx` | the provider row title is the name with its first letter capitalised, and the preset line appears only when it adds something, so `dex` reads **Dex** and a provider named after its preset keeps one line |
| `gateway/control.go`, `gateway/store.go`, `internal/host/portal/admin.go`, `internal/host/portal/store.go` | an optional `since` in unix seconds on the request log, egress audit and VM events, so Activity's range filters at the source |
| `PRODUCT.md` §2.1, §6 | the five pages that are built |
