# Loftbox Userflows

Normative userflows for Loftbox as a general knowledge-work workspace, aligned with [PRINCIPLES.md](PRINCIPLES.md), [DESIGN.md](../design-rules/DESIGN.md), and [PRODUCT.md](../../PRODUCT.md).

> **Note on zero-interstitial wake (Flow 1):** Today a workspace that is not running sends the browser to the `/wake` page on `publicUrl` ([PRODUCT.md](../../PRODUCT.md) §2.1, §4.1, §5.4). Flow 1 below adopts zero-interstitial entry straight into `web/workspace` on `workspaceUrl` so users never stare at a VM-boot screen; implementing that host routing change updates `PRODUCT.md` in the same backend commit.

---

## Surfaces and Origin Boundary (P8)

Tenant content never loads on the portal origin.

| Origin | App | Role |
| --- | --- | --- |
| Portal (`publicUrl`) | `web/portal` | OIDC sign-in, signed-out, and admission-denied states |
| Portal (`publicUrl/admin/*`) | `web/admin` | Operator/admin console (Tenants, Agents, Sessions, Models & budgets, Egress, Activity) |
| Workspace (`workspaceUrl`) | `web/workspace` | Main knowledge-work desk (Task rail, Conversation, Deliverable Preview, Files, Desktop, Terminal) |
| Workspace (`workspaceUrl/desktop/`) | `web/desktop` | Embedded and full-window noVNC desktop viewer |

---

## Flow 1 — Sign-In and Zero-Interstitial Workspace Entry

**Surface:** `web/portal` → `web/workspace`

1. **Unauthenticated entry:** Visiting `publicUrl` or an unauthenticated `workspaceUrl` opens the OIDC sign-in screen listing configured providers (`Google`, `Microsoft`, generic, or dev `Dex`).
2. **Admission gate:**
   - *Refused* or *Suspended*: the sign-in page on `publicUrl` explains why access is blocked in one sentence mapped from `?error=` (`refused`, `suspended`, or a sign-in failure) above the provider list, never as a raw HTTP error.
   - *Admitted*: portal sets `loftbox_session`, redirects through `/_loftbox/enter?code=…` on `workspaceUrl` to set `loftbox_ws`, and opens `web/workspace` immediately with **no `/wake` interstitial**.
3. **Silent background wake:**
   - The workspace shell renders immediately; the user can browse history or start typing right away.
   - If the tenant VM wakes within ~1 s, connection is completely silent.
   - If slot allocation or VM boot takes longer (`queued` or `starting`), the footer keeps its fixed height and swaps its label to *"Starting workspace…"* (or *"Waiting for a free workspace slot…"*) after a short delay, so nothing flashes or shifts. Any prompt submitted while starting queues and dispatches automatically once `loftd` is ready.
   - Drafts are kept per tenant and per task (text, attachments and quotes) in `localStorage`, once `/status` identifies the workspace. A reload, task switch or closed tab returns what was typed. The open task and an open center view such as Settings are kept in the same tenant's namespace. A stored task that no longer exists, or that belongs to another agent, falls back to a New task without a notice, and the restore never sends a prompt. Pending first prompts retain their draft until acknowledged.
   - If the connection drops, one calm status bar says *"Reconnecting to your workspace… Your draft is safe."*, or *"You're offline. Your draft is safe and work will resume once you're back."* with a secondary **Reconnect**. Reconnecting re-lists sessions and re-attaches the open task so missed updates replay.
   - If boot times out (`failed` after 120 s), an inline error names the boot timeout and automatically recovers on window focus or next send if a slot becomes healthy.
4. **Idle sleep and tab return:** After `idleTimeout` (default `30m` with no user activity and `busy=false`), the VM stops. Returning to an existing tab stays inside `web/workspace`, silently wakes the VM on focus or input, and restores all sessions and `/var/lib/loft/workspace` files.

---

## Flow 2 — Starting a Task and Bringing Context

**Surface:** `web/workspace`

1. **Focused empty state:** New tasks start on a centered canvas (*"What should we work on?"*) with the right-hand pane **collapsed by default** on a blank task.
2. **Providing input and files:**
   - Type an instruction in the composer.
   - Click a general-work starter suggestion: it fills the composer (hover previews it) so the user can edit before sending; *Show other ideas* rotates the set.
   - Drag, drop, paste, or pick files directly in the composer (`PUT /files/*`, creating attachment chips with zero redundant upload confirmation), or type `@` to reference existing workspace files. Same-name uploads get a new name. Sending waits for successful uploads; failed uploads leave the draft unsent, and navigating to another task never sends the old draft there.
3. **Agent selection and user sign-in:**
   - New task opens a draft. The composer’s model picker offers the enabled ACP agents. Settings lets the user choose a default agent for this browser, falling back to the workspace default.
   - If an agent configured for `signIn: "user"` is unauthenticated, one line above the conversation says **Sign in to \<Agent\> to continue**. Its **Sign in** action opens **Settings → Agent accounts**, which offers that agent's ACP `authMethods`: a terminal method runs in a small sign-in terminal in the row, and a device-code method shows the provider's link and code. Codex keeps the link and code available while the user finishes in their browser, with cancellation of the pending provider login. The waiting task starts again once sign-in succeeds.

---

## Flow 3 — Live Execution, Steering, and Attention Triage

**Surface:** `web/workspace`

1. **Live work stream:** Sending creates a session (`session.new` → correlated `session` → `prompt`) and streams ACP `session/update` notifications. Opening an existing session attaches to it and replays its history:
   - Collapsible **Work block** shows *"Working… 12s"* with the latest five steps in plain English while running, or *"Waiting for you…"* while an approval or card holds the turn, and folds to *"Worked for 42s"* (or plain counts such as *"Read 1 file, visited 2 pages"*) when finished. Failed steps read **Failed** and stay pinned in the live preview, and a live browser or desktop step offers **Watch** to open the Desktop tab. An expanded shell step shows the command it ran above its output, so the record still says what ran after the turn settles.
   - Active **Plan** renders as a *"Step 2 of 4 · <step>"* pill above the composer while running and retires once the turn completes.
   - Rich responses render Markdown, tables, code, tool screenshots, and sandboxed HTML visuals / MCP Apps.
2. **In-flight user control:**
   - **Stop** (`cancel`) ends the turn cleanly and records `"You stopped this reply."`.
   - **Queue / Steer while running:** Users can type and submit a follow-up while a turn runs without losing progress or hitting Stop first. Follow-ups wait in a *Queued messages* panel above the composer (removable) and send when the turn ends; after Stop they stay unsent with *Send now*.
3. **Attention-first task rail:** When multiple tasks exist, the sidebar orders work by attention priority rather than raw timestamps. Each task holds one ranked status — `approval`, `waiting-user`, `failed`, `working`, `unread`, `idle`, `settled` — which picks the row's status mark and its one secondary line. The status comes from the session list itself: a task blocked on an approval is ranked from `loftd`'s session summary, so a reload shows it under **Needs you** before the task is opened, and the ranking clears when the request is answered, the turn ends or the connection drops.
   1. **Needs you** (amber dot, grey question mark when the outcome is unknown, red dot for a failed turn) — pending approval, a pending question or desktop handoff, an error requiring action, a dropped connection mid-turn, or a provider limit that resets later. Rows name the reason in plain words: *Approval needed*, *Waiting for your answer*, *Your turn on the desktop*, *Connect app to continue*, *Couldn't finish*, *Lost the workspace connection mid-turn*. Approvals sort first and are never folded; the section shows five rows, keeps the active task visible, and folds the rest behind **Show N more** / **Show fewer**.
   2. **Working** — actively running tasks with a live *Working · 12s* line (VM stays awake while `busy=true`); running tasks cannot be settled.
   3. **Recent** — open tasks; background tasks that complete while viewed elsewhere show a green **unread** dot until opened.
   4. **Settled (N)** — a collapsed section of filed tasks; settling never stops running work, stays searchable, and any new activity, approval or error moves the task straight back out.
   - A row's trailing ghost `more` menu settles the task or moves it back to *Recent*; it stays reachable by hover, focus and touch.
4. **Partial replies:** If a turn ends with an error after some prose, the reply says *"This reply stopped early"* above the notice. The last turn offers **Continue task** (sends *"Continue from where you stopped without repeating completed steps."*) when there is work to resume, otherwise **Send again**.
5. **Reload and non-resumable agents:** Reloading replays `/var/lib/loft/sessions/<id>.jsonl` for all agents, and returns you to the task you were on without raising a new-result dot on it; a settled task stays settled. If an agent lacks `loadSession`, past history remains readable with an explicit read-only banner and a one-click **Continue in a new task** action.

---

## Flow 4 — Approvals, Clarifying Questions, and Non-Degradation

**Surface:** `web/workspace`

1. **Approval card (`session/request_permission`):**
   - Renders inside the thread on a distinct trust surface with plain-English intent (*"Loft would like to save `q3-sales-summary.md`"*, or *"Loft would like to run a command"* with that command shown in full under it in monospace), the exact scope (*Your files / `q3-sales-summary.md`*), expandable diff preview, primary **Allow**, secondary **Always allow in this task**, and quiet ghost **Don't allow**. A call that carries no command keeps its own title, so other agents and tools read exactly as before.
   - **Decide from the card:** a permission request must be answerable without opening anything else, so the command a shell step will run is on the card, never behind a "technical details" disclosure.
   - **De-escalation:** extra options fold into a **More** menu, where the generic *Always allow* / *Always deny* read **Always allow in this task** / **Always deny in this task**; the card names the action in plain words (*"Loft would like to run a command"*, not *"shell"*), and a raw tool name becomes the same action in the settled row. Pressing `Escape` collapses the card to one *Approval needed · Show* row so the thread stays readable while the user decides.
   - **Decline with guidance:** Typing in the composer while an approval is pending (placeholder *"Or tell <Agent> what to do instead…"*) declines it and sends the message next, redirecting the agent in one step. The settled row says what declining meant and names the command again after the card folds: *"You declined: run `ls -la` — <Agent> will try another way or ask you."*, and an allowed one reads *"You allowed: run `ls -la`"*.
   - **Multi-tab determinism:** Answering in any tab resolves the card across every tab attached to that session.
2. **Clarifying questions (`QuestionCard`):** Structured agent questions are a short wizard: a header badge, a step counter for multi-question cards, numbered choice rows with a **Suggested** badge on the recommended option, a pinned *"Type something else…"* row for free text, number-key shortcuts, **Skip**, **Next** / **Send answer**, and **Minimize**, which folds the card to one row without losing answers. The answer is dispatched as a normal prompt after the current turn ends; the finished card keeps a `Q` / `✓` recap of every question and answer.
3. **Session controls:** Model selector and approval mode (`Ask first` / `Automatic`) live quietly in the composer footer (`session/set_config_option`) on one non-wrapping row that stays one row at 390 px and at 1498 px with the right pane open: the selects truncate their labels, the icon-only controls keep their accessible names and tooltips, and **Send** or **Stop** is always shown.

---

## Flow 5 — Deliverables, In-Pane Preview, and Targeted Revision

**Surface:** `web/workspace`

1. **Files from this reply:** Files created or modified by completed edits appear together in one *"N files from this reply"* card at the end of the turn (separate from collapsed tool activity); each row opens the file in the right pane and offers Download.
2. **In-pane Deliverable Preview (right pane):**
   - Clicking a deliverable card or file opens an inline viewer beside the conversation: rendered Markdown, readable CSV table, image/screenshot, fit-to-width PDF, or sandboxed HTML report/chart.
   - Header bar provides `Your files / <path>`, **`Ask to revise`** (attaches the file as context in the composer and returns to the task), `Rendered` / `Source` for Markdown, `Copy` (reporting *Copied* or *Couldn't copy*), **Full screen** / **Exit full screen** (`Esc` also leaves it), `Show in files`, and `Download` (`GET /files/*`).
   - Previews admit their state: a spinner while an image, page or PDF loads, and *"Couldn't open this file · Download it instead, or ask the agent to save it again."* when it cannot be shown. HTML renders from the bounded, sandboxed `/preview/*` response; PDF and images use that route's explicit media types. Downloads still use `/files/*`.
   - **Center tabs:** opening a file adds or selects its tab in the header strip; the strip scrolls the selected tab into view, caps every tab at `max-w-40`, and scrolls inside itself with no visible scrollbar, so a row of open files never widens the page. Closing the right pane leaves no box behind once its slide ends, so the page never scrolls sideways.
3. **Targeted revision:** Selecting text inside an assistant message or preview surfaces **Cite in composer**, which adds the excerpt to the draft as a removable quote chip (sent as a Markdown blockquote with its source) so the user can request localized changes without restating the whole task.
4. **Workspace files tab:** **Files** groups *This task's outputs* and *Other workspace files*, supporting drag/drop & button **Upload** (`PUT /files/*`), **Download**, and per-row **Delete** (`DELETE /files/*`) with an inline confirmation (*"Delete <name>?"* · **Delete** / **Keep**) rather than a dialog. A duplicate upload requires an explicit replace decision. **Show in files** opens the file's parent directory; failed directory loads show an error and offer retry instead of showing another directory's rows.

---

## Flow 6 — Live Desktop Viewing and Secret-Safe Takeover

**Surface:** `web/workspace` + `web/desktop`

1. **Contextual surfacing:** When an agent calls `computer_*` tools, a clickable inline pill (*"Loft is using the browser — Watch"*) opens or focuses the **Desktop** tab rather than forcing an idle desktop pane open on text-only chats.
2. **Watch mode (default):** Displays the live read-only `/desktop/` noVNC stream, captioned with what it is: *"Separate from your own browser — sign-ins stay inside your workspace."* Watching an idle desktop does not start it.
3. **Human takeover (`?control=1`):**
   - Clicking **Take control** requests desktop activation and then the exclusive control lease. The warning-tinted takeover banner (`You're in control · Agent paused on mouse & keyboard`) appears only when the lease is held, while `loftd`'s Cua gate rejects agent `input` and `exec` commands with `human_has_control`.
   - Used for signing into third-party sites, 2FA, CAPTCHAs, or manual edits; credentials entered inside the browser stay out of model context and logs.
   - Clicking **`Hand back to <Agent>`** returns desktop control and lets the agent continue.
4. **Pop-out desktop:** Opens `/desktop/` in its own window for extended manual work while keeping the workspace task intact.

---

## Flow 7 — Terminal, Workspace Context, and Evidence-Based Recovery

**Surface:** `web/workspace`

1. **Terminal (`/terminal/ws`):** Quiet secondary right-pane tab opened on demand and kept mounted across tab and layout switches so running commands and CLI-only tools preserve state. A disconnected session visibly offers reconnect and preserves unsent input.
2. **On-demand Workspace Context popover:** Clicking the sidebar footer opens VM status, storage consumption and disk use, plus the continuity line *"Your work runs in your workspace — you can close this tab and it keeps going."*, and offers **Reconnect** while the connection is offline.
3. **Evidence-based error recovery:**
   - **Budget / hourly spend limit (`429 loftbox_budget` + `Retry-After`):** Inline notice states the exact limit hit and reset timestamp; conversation history stays intact and unlocks automatically once the window resets.
   - **Hosted-tool refusal (`400`) or egress denial:** Names the refused tool type or blocked host and the admin policy remediation.
   - **Transient connection loss:** Reconnects automatically on visibility/focus with capped backoff, and the calm banner names it instead of flashing (*Reconnecting… Your draft is safe.* / *You're offline. Your draft is safe and work will resume once you're back.* + **Reconnect**). A resync runs `sessions.list` before the active `session.attach`, so missed updates and recorded turn outcomes reappear without a reload. It does not resend unacknowledged mutations.

---

## Flow 8 — Admin Governance

**Surface:** `web/admin` on Portal origin (`publicUrl/admin/*`)

| Page | Capabilities |
| --- | --- |
| **Tenants** | Search and filter identities, refresh VM state and spend vs. budget, distinguish missing or unavailable key data, and inspect slot and queue details; `Suspend` (VM stop, key disable, session delete), `Resume`, `Stop VM`, and `Delete` (explicit confirmation) |
| **Models & budgets** | Set limits for new and existing tenants independently of model selection, choose the global reset period, inspect the catalog, override base, cache and tier pricing (including tier thresholds), set entitled models, and enable individual hosted-tool types for defaults or individual tenants once priced ([PRODUCT.md](../../PRODUCT.md) §1 P10) |
| **Agents** | Configure default and per-tenant access and `gateway` vs. `user` sign-in policy independently for each installed ACP agent, explicitly choosing which fields to override and which to inherit |
| **Sessions** | Inspect each tenant's session inventory, live task status and history capture coverage; confirm cancellation of a running turn, create backups on running workspaces, and download dated backups. Inspect sleeping workspaces without waking them. |
| **Egress** | Switch `denylist` / `allowlist` mode, see automatically protected provider hosts, and add, edit or remove global or per-agent domain rules |
| **Activity** | Inspect gateway request logs, egress audit decisions, and VM lifecycle events for all tenants or one tenant and a chosen time range; refresh or load older retained rows within stated limits |

---

## Flow 9 — Routines, Marketplace, and Settings

**Surface:** `web/workspace` (center-pane tabs; [PRODUCT.md](../../PRODUCT.md) §7.5)

1. **Routines:** Save an instruction with a reminder (once, daily or weekly). A due reminder stays visible until it is marked handled. **Prepare task** fills a new draft for the user to review and send; nothing runs by itself and no approval changes. Edit, pause, resume and delete live in the row menu.
2. **Marketplace:** Browse the active agent's skills, the web app catalog and the admin's connectors. **Add** offers an app in the composer's **Skills and apps** menu and grants nothing: the user signs in to a web app on the desktop, or through a connector's own sign-in page. **Use in a task** fills the composer and never sends.
3. **Settings:** **Account** shows who is signed in, **Open admin** for an admin, and **Sign out**, which ends this browser's workspace and portal sessions. **Agent accounts** holds sign-in for agents on the user's own subscription. Codex shows the connected ChatGPT account and plan, actual usage windows and next resets. Refresh usage, manage the subscription at ChatGPT, or disconnect that account without losing saved tasks. The action is separate from signing out of Loftbox. The default agent for new tasks is saved for this browser. If this browser does not hold an agent's vault key, **Sign in again** asks before it resets that agent's encrypted home.
