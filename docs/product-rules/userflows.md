# Loftbox Userflows

Normative userflows for Loftbox as a general knowledge-work workspace, aligned with [PRINCIPLES.md](PRINCIPLES.md), [DESIGN.md](../design-rules/DESIGN.md), and [PRODUCT.md](../../PRODUCT.md).

> **Note on zero-interstitial wake (Flow 1):** Today [PRODUCT.md](../../PRODUCT.md) (§2.1, §4.1, §5.4) specifies a `/wake` page on `publicUrl`. Flow 1 below adopts zero-interstitial entry straight into `web/workspace` on `workspaceUrl` so users never stare at a VM-boot screen; implementing that host routing change updates `PRODUCT.md` in the same backend commit.

---

## Surfaces and Origin Boundary (P8)

Tenant content never loads on the portal origin.

| Origin | App | Role |
| --- | --- | --- |
| Portal (`publicUrl`) | `web/portal` | OIDC sign-in, signed-out, and admission-denied states |
| Portal (`publicUrl/admin/*`) | `web/admin` | Operator/admin console (Tenants, Models & budgets, Agents, Egress, Activity) |
| Workspace (`workspaceUrl`) | `web/workspace` | Main knowledge-work desk (Task rail, Conversation, Deliverable Preview, Files, Desktop, Terminal) |
| Workspace (`workspaceUrl/desktop/`) | `web/desktop` | Embedded and full-window noVNC desktop viewer |

---

## Flow 1 — Sign-In and Zero-Interstitial Workspace Entry

**Surface:** `web/portal` → `web/workspace`

1. **Unauthenticated entry:** Visiting `publicUrl` or an unauthenticated `workspaceUrl` opens the OIDC sign-in screen listing configured providers (`Google`, `Microsoft`, generic, or dev `Dex`).
2. **Admission gate:**
   - *Not admitted* or *Suspended*: renders a clear inline state on `publicUrl` explaining why access is blocked (`not_admitted` or `suspended`) and offering **Sign in with another account** (never a raw HTTP error or generic retry).
   - *Admitted*: portal sets `loftbox_session`, redirects through `/_loftbox/enter?code=…` on `workspaceUrl` to set `loftbox_ws`, and opens `web/workspace` immediately with **no `/wake` interstitial**.
3. **Silent background wake:**
   - The workspace shell renders immediately; the user can browse history or start typing right away.
   - If the tenant VM wakes within ~1 s, connection is completely silent.
   - If slot allocation or VM boot takes longer (`queued` or `starting`), a quiet, non-jumping status line appears in the composer/footer (*"Starting workspace…"* or *"Waiting for a free workspace slot…"*). Any prompt submitted while starting queues and dispatches automatically once `loftd` is ready.
   - If boot times out (`failed` after 120 s), an inline error names the boot timeout and automatically recovers on window focus or next send if a slot becomes healthy.
4. **Idle sleep and tab return:** After `idleTimeout` (default `30m` with no user activity and `busy=false`), the VM stops. Returning to an existing tab stays inside `web/workspace`, silently wakes the VM on focus or input, and restores all sessions and `/var/lib/loft/workspace` files.

---

## Flow 2 — Starting a Task and Bringing Context

**Surface:** `web/workspace`

1. **Focused empty state:** New tasks start on a centered canvas (*"What should we work on?"*) with the right-hand pane **collapsed by default** on a blank task.
2. **Providing input and files:**
   - Type an instruction in the composer.
   - Click a general-work starter suggestion: it fills the composer (hover previews it) so the user can edit before sending; *Show other ideas* rotates the set.
   - Drag, drop, paste, or pick files directly in the composer (`PUT /files/*`, creating attachment chips with zero redundant upload confirmation), or type `@` to reference existing workspace files.
3. **Agent selection and user sign-in:**
   - Defaults silently to `defaultAgent`. Other admin-enabled agents live in the sidebar `+ New task` split menu.
   - If an agent configured for `signIn: "user"` is unauthenticated, an inline **Sign in to \<Agent\>** card renders its ACP `authMethods` (automatically opening the **Terminal** tab when `auth.terminal` is required) and resumes the task once sign-in finishes.

---

## Flow 3 — Live Execution, Steering, and Attention Triage

**Surface:** `web/workspace`

1. **Live work stream:** Sending creates/attaches a session (`session.new` → `session.attach` → `prompt`) and streams ACP `session/update` notifications:
   - Collapsible **Work block** shows *"Working… 12s"* with the latest five steps in plain English while running, and folds to *"Worked for 42s"* (or plain counts such as *"Read 1 file, visited 2 pages"*) when finished.
   - Active **Plan** renders as a *"Step 2 of 4 · <step>"* pill above the composer while running and retires once the turn completes.
   - Rich responses render Markdown, tables, code, tool screenshots, and sandboxed HTML visuals / MCP Apps.
2. **In-flight user control:**
   - **Stop** (`cancel`) ends the turn cleanly and records `"You stopped this reply."`.
   - **Queue / Steer while running:** Users can type and submit a follow-up while a turn runs without losing progress or hitting Stop first. Follow-ups wait in a *Queued messages* panel above the composer (removable) and send when the turn ends; after Stop they stay unsent with *Send now*.
3. **Attention-first task rail:** When multiple tasks exist, the sidebar orders work by attention priority rather than raw timestamps:
   1. **Needs you** (amber) — pending approval, clarifying question, agent sign-in, or error requiring action.
   2. **Working** — actively running tasks with subtle one-line progress (VM stays awake while `busy=true`).
   3. **Recent** — open tasks; background tasks that complete while viewed elsewhere show a green **unread-done** dot until opened.
   4. **Settled** (collapsed section) — finished tasks tucked away; settling never stops running work, stays searchable, and automatically returns a task to *Recent* or *Needs you* on new activity.
4. **Reload and non-resumable agents:** Reloading replays `/var/lib/loft/sessions/<id>.jsonl` for all agents. If an agent lacks `loadSession`, past history remains readable with an explicit read-only banner and a one-click **Continue in a new task** action.

---

## Flow 4 — Approvals, Clarifying Questions, and Non-Degradation

**Surface:** `web/workspace`

1. **Approval card (`session/request_permission`):**
   - Renders inside the thread on a distinct trust surface with plain-English intent (*"Loft would like to save `q3-sales-summary.md`"*), expandable diff/command preview, primary **Allow**, secondary **Always allow in this task**, and quiet ghost **Don't allow**.
   - **Decline with guidance:** Typing in the composer while an approval is pending (placeholder *"Or tell <Agent> what to do instead…"*) declines it and sends the message next, redirecting the agent in one step.
   - **Multi-tab determinism:** Answering in any tab resolves the card across every tab attached to that session.
2. **Clarifying questions:** Structured agent questions present clear choice pills (marking any recommended option) alongside a free-text reply box.
3. **Session controls:** Model selector and approval mode (`Ask first` / `Automatic`) live quietly in the composer footer (`session/set_config_option`).

---

## Flow 5 — Deliverables, In-Pane Preview, and Targeted Revision

**Surface:** `web/workspace`

1. **Files from this reply:** Files created or modified by completed edits appear together in one *"N files from this reply"* card at the end of the turn (separate from collapsed tool activity); each row opens the file in the right pane and offers Download.
2. **In-pane Deliverable Preview (right pane):**
   - Clicking a deliverable card or file opens an inline viewer beside the conversation: rendered Markdown, sortable/readable CSV table, image/screenshot, fit-to-width PDF, or sandboxed HTML report/chart.
   - Header bar provides `Back to files`, filename (single-line truncated without crushing controls), `Copy`, `Download` (`GET /files/*`), and **`Ask to revise`** (attaches the file as context in the composer).
3. **Targeted revision:** Selecting text inside an assistant message or preview surfaces **Cite in composer** so the user can request localized changes without restating the whole task.
4. **Workspace files tab:** **Files** groups *This task's outputs* and *All workspace files*, supporting drag/drop & button **Upload** (`PUT /files/*`), **Download**, and per-row **Delete** (`DELETE /files/*`).

---

## Flow 6 — Live Desktop Viewing and Secret-Safe Takeover

**Surface:** `web/workspace` + `web/desktop`

1. **Contextual surfacing:** When an agent calls `computer_*` tools, a clickable inline pill (*"Loft is using the browser — Watch"*) opens or focuses the **Desktop** tab rather than forcing an idle desktop pane open on text-only chats.
2. **Watch mode (default):** Displays the live read-only `/desktop/` noVNC stream.
3. **Human takeover (`?control=1`):**
   - Clicking **Take control** activates an unmistakable warning-tinted takeover banner (`You're in control · Agent paused on mouse & keyboard`) while `loftd`'s Cua gate rejects agent `input` and `exec` commands with `human_has_control`.
   - Used for signing into third-party sites, 2FA, CAPTCHAs, or manual edits; credentials entered inside the browser stay out of model context and logs.
   - Clicking **`Hand back to <Agent>`** returns desktop control and lets the agent continue.
4. **Pop-out desktop:** Opens `/desktop/` in its own window for extended manual work while keeping the workspace task intact.

---

## Flow 7 — Terminal, Workspace Context, and Evidence-Based Recovery

**Surface:** `web/workspace`

1. **Terminal (`/terminal/ws`):** Quiet secondary right-pane tab kept mounted across tab switches so running commands and CLI-only tools preserve state.
2. **On-demand Workspace Context popover:** Clicking the sidebar footer opens VM status, storage consumption, workspace instructions (`AGENTS.md`), and session context/cost usage without crowding the main UI.
3. **Evidence-based error recovery:**
   - **Budget / hourly spend limit (`429 loftbox_budget` + `Retry-After`):** Inline notice states the exact limit hit and reset timestamp; conversation history stays intact and unlocks automatically once the window resets.
   - **Hosted-tool refusal (`400`) or egress denial:** Names the refused tool type or blocked host and the admin policy remediation.
   - **Transient connection loss:** Reconnects automatically on visibility/focus and replays missed session events without requiring a manual reload button.

---

## Flow 8 — Admin Governance

**Surface:** `web/admin` on Portal origin (`publicUrl/admin/*`)

| Page | Capabilities |
| --- | --- |
| **Tenants** | View tenant identity, slot, VM state, last seen, and spend vs. budget; `Suspend` (immediate VM stop, key disable, session delete), `Resume`, `Stop VM`, and `Delete` (explicit confirmation) |
| **Models & budgets** | Inspect catalog, override model pricing, set entitled models, budgets, RPM, and optional USD/hour limits, and enable individual hosted-tool types once priced ([PRODUCT.md](../../PRODUCT.md) §1 P10) |
| **Agents** | Configure per-tenant access and `gateway` vs. `user` sign-in policy per installed ACP agent |
| **Egress** | Switch `denylist` / `allowlist` mode and edit global or per-agent domain rules |
| **Activity** | Inspect gateway request logs, egress audit decisions, and VM lifecycle events |
