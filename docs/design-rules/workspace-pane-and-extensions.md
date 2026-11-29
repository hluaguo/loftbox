# Workspace Pane and Extensions

How Loftbox handles the right pane and its motion, the computer, files, connectors, admin permission, skills and artifacts. It follows the second round of the [Cindy study](cindy-study.md) (Cindy at `39078fc3`, 2026-11-28).

Each section lists what Cindy does, what Loftbox does, and what is built. "Built" means the UI and the backend it talks to both run. "Needs a decision" means [PRODUCT.md](../../PRODUCT.md) has to change before a backend can be built, and until then no surface renders for it. Rules that come from this page live in [DESIGN.md](DESIGN.md) §4–§6.

---

## Summary

| Topic | Cindy | Loftbox | State |
| --- | --- | --- | --- |
| Right pane motion | 200 ms width slide, run only when the user toggles. Session switches change instantly. | Same rule. The pane stays mounted, so the desktop and terminal keep their connection. | Built |
| Right pane contents | Tabs you add with `+` (file browser, browser, terminal, review, subagents, plugin panels). Pinned global tabs. Detach and maximize. | A fixed set: Desktop · Files · Terminal. No `+`, detach or maximize. Opened files go to the center (below). | Built |
| Computer | Remote takeover mask replaces the composer, with "Take back". Inline Watch. | A **hand-back bar** above the composer while this tab holds the desktop, a per-tab **Desktop** header, and a **Your turn on the desktop** card when the agent asks for you. | Built |
| Files and preview | Lightbox over the whole window with a per-type viewer (zoom, pages, find, source view). | **Center tabs beside the task**, kept per task. Markdown, tables, images, PDF, text, and sandboxed web pages. | Built |
| Artifacts | "Artifact" label, "Open web preview", MCP App cards inside messages. | HTML deliverables open in a sandboxed preview. Interactive MCP App cards wait for connectors. | HTML built, MCP Apps need a decision |
| Connectors | User-added remote MCP (URL, bearer token, headers) and plugin market trust labels. In-chat "connect account" card that ends the turn and resumes after OAuth. | Admin-curated catalog with one **Connect** action per app, and tokens kept on the host. | Not built: no surface until a connector policy exists in PRODUCT.md |
| Ask your admin | Organization skill distribution, per-plugin trust labels | One pattern for anything the admin controls: say who decides, then one action. Gateway refusals (hosted tools, budget) are plain notices with the raw error under Details. | Not built: needs a decision (a request path with no backend would be a fake) |
| Skills | SkillHub (install, import, org distribution), `/` palette | Skills are the agent's ACP `available_commands`. A **Skills** section in the composer menu, a skill chip, and admin-provided skills labelled | Built on real ACP, admin distribution needs a decision |

## Right pane motion

Cindy's `RightSidebar` owns the width and animates only when the user flips the toggle (`requestAnimateNextChange()`). Restoring a session or resizing the window never animates. We copy that rule exactly.

- `SplitView` is always mounted. The side panel is `collapsible` and goes to size 0 when closed. At size 0, ui-sdk marks the panel `inert`, so it leaves the tab order and the accessibility tree.
- `toggleSide()` in `app.tsx` sets `animating` for 240 ms. While it is set, both panels transition `flex-basis` over `--motion-base` (200 ms) with `--motion-ease-move` (`cubic-bezier(0.4, 0, 0.2, 1)`, new). Dragging the handle never animates. Under reduced motion the change is instant.
- Keeping the pane mounted fixes a real problem. Before, closing the pane unmounted the noVNC iframe and the terminal socket, so reopening reconnected both and lost the terminal output.
- Measured in Chrome: open goes 0 → 71 → 542 → 723 → 824 → 838 px over about 200 ms, and close mirrors it.

**Not adopted:** the `+` add-panel menu, pinned global tabs, detach to a window, and maximize. They suit developers who build their own layouts. Our users need to find the same three things in the same place every time. Revisit if MCP Apps need a docked panel.

## Computer

Cindy's `TakeoverMask` replaces the composer when someone else drives the session ("…is remotely taking over this session · Take back"). Loftbox inverts the roles: the **human** takes the desktop from the agent (PRODUCT §7.3, `human_has_control`).

- **One name.** The pane, its tab, its header, the machine behind it and its control lock are all **Desktop**. The Chromium running inside it is **the desktop's browser**, never "Browser" on its own: the workspace popover row reads **Desktop browser**, and the scope popover says tools reach "the desktop's browser first, then the desktop itself" (DESIGN §7, Terminology).
- **Control is per tab, and only the viewer knows.** `/status`'s `desktop.control` says *some* viewer holds the lock, not that this one does; a second tab's pane that read it showed "You're in control" and **Hand back to Loft** while its own viewer was read-only. So the pane's state comes from the frame: `/desktop/` reports `{type: "loftbox/desktop/control", phase}` to its parent on connect and on refusal (`web/shared/src/api/desktop.ts`), and `SidePane` listens for it on the workspace origin. The phase is `held` (this socket asked for control and the desktop let it in), `refused` (it asked and `/status` said the lock was taken, so it opened read-only) or `watching` (it never asked, or lost the socket). The parent passes intent the other way in the frame URL: `?control=1&attempt=N`, where `N` grows on every **Take control** so a refused tab can ask again.
- `App` keeps that phase (`held`/`refused`/`watching`), so the conversation can see it. While this tab holds control, a `TakeoverBanner` sits above the composer: "You're using the desktop. Loft can look but won't click or type until you hand it back." It has a **Hand back** button. A refused tab shows "Someone else is controlling this desktop." in the pane header with **Take control**, and never the banner.
- The banner doesn't block the composer. Cindy disables input because a remote person owns it; here the user owns both sides, and "Never block typing" (DESIGN §6) wins.
- **The lock itself is unchanged:** `loftd` refuses a second `?control=1` socket with `1013` and revokes one that stops answering; this is the UI telling the truth about it, not a new lock. noVNC's `disconnect` event carries only `clean`, so the close code is not available to the viewer; the `/status` verdict before each attempt is what decides `refused`, and a lost holder reports `watching` until its reconnect resolves.
- **Needs a decision:** the agent asking for the human, for example a sign-in page where only the user should type the password. Cindy's model is the account card (see Connectors). For the desktop we propose that an agent-side `computer_request_handoff` tool in `loftd computer-mcp` ends in a `Your turn on the desktop` card with **Take control**. The gate already denies input while a human holds control, so only the request is new.

## Files and preview

Cindy opens every attachment in a full-window lightbox (40 px inset, scrim, 64 px header, per-type toolbar). It suits a coding app where previews are brief. Loftbox is a coworking desk, where the file *is* the outcome and the user keeps talking about it. So the preview lives in the right pane, next to the conversation.

- Opening a deliverable, or clicking a file name in Files, adds a tab named after the file. Its header shows the type tag, name, **Show in files**, **Download** and **Close preview**.
- Viewers are picked by extension (`previewKind`):

| Kind | Extensions | Viewer |
| --- | --- | --- |
| markdown | md | `RichText` |
| table | csv, tsv | table, quoted cells handled |
| page | html | sandboxed iframe (see Artifacts) |
| pdf | pdf | the browser's viewer in an iframe |
| image | png, jpg, gif, webp, svg | fitted `<img>` |
| text | txt, json, log, yaml… | monospace, wrapped |
| none | everything else | "…files can't be previewed here", plus Download |

- Text comes from the new `FilesApi.read(path)`, which maps to `GET /files/<path>`, the endpoint `downloadUrl` already uses. The loftd change is a one-line client method, with no new endpoint.
- Following Cindy: never pretend a file can be previewed, closing only closes (it never deletes), and the file name truncates without squeezing the buttons.

## Artifacts

An artifact is a deliverable you look at or use rather than read: a chart, a one-page site, a small calculator. PRINCIPLES.md §4 already sends rich interaction to "a sandboxed HTML deliverable or MCP App rather than a Core view".

- **HTML deliverables (built):** the preview is an `<iframe sandbox="allow-scripts">` loaded from the file URL, never `srcdoc` (`loftbox-guard/no-unsafe-dom-html`). Without `allow-same-origin`, the page has an opaque origin, so it can't read the workspace's cookies, storage or `/files`. A footer says so in plain words.
- **Security follow-up (loftd):** the sandbox attribute protects only the preview. **Download** and a direct link still load `/files/x.html` on the workspace origin, where scripts would run with the user's `loftbox_ws` cookie. loftd should serve `text/html` (and SVG) from `/files/*` with `Content-Security-Policy: sandbox` or `Content-Disposition: attachment`. This is a P8-adjacent gap. Track it before HTML deliverables ship.
- **MCP App cards (needs a decision):** Cindy renders `ui://` resources from MCP tools as cards inside messages, through the official App SDK, with page tools that need approval and a source label. That only makes sense once connectors exist, and it needs the same origin isolation as above.

## Connectors

Cindy offers two paths: a **market** of plugins with trust labels (Cindy official, Reviewed, Verified publisher, Organization, Unverified, Custom MCP), and **settings.mcp**, where the user pastes an endpoint URL, a bearer token and headers. A non-technical business user can't judge either one. Cindy's best idea is the account card (`connect_account`, from `bot-authorization-cards.md`):

1. When a tool needs an account that isn't connected, the call returns `SETUP_REQUIRED` and the turn ends. The tool hasn't run.
2. A card in the conversation offers **Connect**. OAuth runs in the browser, and the card shows "Waiting for browser authorization", then "Account connected · The task will continue."
3. The host confirms that the account really is ready, then resumes the agent through the normal input queue, without faking a user message or replaying side effects.
4. Credentials stay in host memory and never enter the card, the transcript, logs or the agent.

**Loftbox proposal:**

- **The admin curates, the user connects.** The admin turns on catalog entries per tenant (HubSpot, Google Drive, Gmail, Salesforce…), the same way agents are turned on (§7.4). Users only see what the admin enabled, plus what they could ask for. Users never paste URLs or tokens, so the Cindy settings.mcp form is not adopted.
- **Tokens never enter the guest.** This follows the spirit of P2 (no operator-held key in a guest) and P7. A connector's OAuth refresh token belongs to the user, but a compromised agent would leak it. Run remote MCP traffic through a host-side connector proxy, like the gateway, that attaches the token. The guest gets a per-tenant MCP URL it can't use anywhere else. Egress audit and admin policy then cover connector traffic too.
- **ACP fit:** connectors become entries in `session/new` `mcpServers`, next to `loftd computer-mcp`. So **a change applies to tasks you start next**, which the menu says outright. For a mid-task connection, use MCP's URL-mode elicitation (Cindy's `titleMcpUrl`, "Complete the request from {{server}}") as the in-chat card.
- **P10 is a separate path:** provider-hosted `remote_mcp` stays refused. Connectors run through our own proxy, not the provider's.

**Not built:** there is no connector surface. `loftd` has no `connectors` member, the workspace has no catalog and no sidebar row for one, and no in-chat connect card renders, because nothing backs them. When a connector policy lands in PRODUCT.md, the catalog returns as a rail destination ([Navigation and settings](#navigation-and-settings-2026-11-28)) with one action per app:

| State | Hint | Action |
| --- | --- | --- |
| connected | app description | ✓ Connected |
| available | app description | **Connect** |
| connecting | "Finish signing in in the new browser tab" | spinner · Signing in… |
| needs-admin | "Not turned on for your workspace" 🔒 | **Ask admin** |
| requested | "Your admin has been asked" | ✓ Asked |

## Ask your admin

There is one pattern for anything the admin controls: connectors, hosted tools (P10), agents, models, and budgets.

1. **Say who decides, in plain words:** "Not turned on for your workspace", not "403", "policy" or "forbidden".
2. **One action, once a backend exists:** **Ask admin**. Nothing is sent anywhere else; the request lands on the admin's Activity page. Until that path exists the notice carries only the explanation, because a button that says **Asked** while sending nothing is a fake.
3. **Confirm, then stop asking:** **Asked**, and the row stays quiet until the admin decides.
4. **Never imply the user did something wrong**, and never show a way around it.

The same copy should replace raw gateway errors. A `400` for a refused hosted tool, and `429 loftbox_budget`, become an `ErrorNotice` that says what is off, who can turn it on, and (for budgets) when it resets from `Retry-After`. PRINCIPLES.md "Evidence-grounded errors" already asks for this. **Needs a decision:** a portal `access_requests` table with `{tenant, user, kind, target, created, decided}` and an Activity page section, plus the client call the **Ask admin** action would make.

## Skills

Cindy's SkillHub is a store: install, import a zip or SKILL.md, versions, usage stats, organization auto-install (`GET /api/skills-hub/auto-install`). Most of it is for people who write skills.

Loftbox uses the protocol it already has. **ACP `available_commands_update` is the skill list.** loft-agent (or any ACP agent) advertises its skills, and the UI just shows them.

- `SessionView.commands` holds each task's commands. `WorkspaceState.commands[agent]` keeps the latest set per agent, so Home can show skills before any task exists.
- The **Skills** section of the composer menu shows a title from the command name ("weekly-update" → "Weekly update"), the description, and "· From your admin" when `_meta["loftbox/source"] === "admin"`.
- Picking a skill puts `/name ` at the start of the draft. The composer then shows a chip with the skill and its input hint ("Add which competitors"). The sent message shows the same chip instead of the raw slash text. Typing `/name` by hand works too. The prompt is plain ACP text, so it works with any agent that supports commands.
- **Why a menu and not only a `/` palette:** the slash convention is invisible to business users. The menu makes skills discoverable, and the slash still works for people who know it.
- **Needs a decision:**
  - **Admin-distributed skills.** The portal would write a skill bundle into the config share at bind, as it does for `agents.json`. loft-agent would load it read-only and tag those commands `loftbox/source: admin`.
  - **Replay for Home.** loftd should cache the latest `available_commands_update` per agent and send it after `sessions.list`, which `loftd` already does. Without that, Home shows skills only after a task has been opened.

## Changes in this round

| Area | Change |
| --- | --- |
| `shared/src/ui/split.tsx` | Always mounted, controlled layout, collapsible side panel, animates only while `animating` is set |
| `shared/src/theme/theme.css` | `--motion-ease-move` |
| `shared/src/ui/tabs.tsx` | Tab labels truncate at `max-w-40` |
| `shared/src/ui/icon.tsx` | `plug`, `book`, `lock`, `external` |
| `shared/src/api/protocol.ts` | `FilesApi.read` |
| `workspace/src/views/file-preview.tsx` | `FilePreview`, `previewKind`, `parseTable` |
| `workspace/src/views/tools-menu.tsx` | `ToolsMenu`, skill helpers |
| `workspace/src/views/conversation.tsx` | Skill chip in composer and sent messages, `TakeoverBanner`, tools menu in the toolbar |
| `workspace/src/views/side-pane.tsx` | Preview tab, file names open the preview, desktop control lifted |
| `workspace/src/app.tsx` | `toggleSide`, preview and control state, commands per agent |
| `workspace/src/state/workspace.ts` | `available_commands_update` → `commands` |

## Navigation and settings (2026-11-28)

Two placements in the current shell are wrong, and both come from the same mistake: an account-level thing and a workspace-level thing were put inside a task.

### Connectors wait for a policy

A connector is a workspace setting, so it must never look like a per-message action in the composer. That rule holds for the next destination; no connector destination is built today.

- The catalog, its rail row and its count were removed with the stub they rendered. The composer menu keeps **Skills** only, and no in-chat connect card renders, because nothing backs one. The composer plug icon no longer opens **Skills and connectors**.
- When a connector policy lands in PRODUCT.md, the catalog returns as one 32 px row under the task sections and above the footer (`plug` icon, 13 px label, `2/4` in `text-xs tabular-nums text-ink-subtle` on the right), never a submenu. A new destination is a row here, not another menu in the composer.
- A row opens the center pane as a view like a task, not a right-pane tab and not a dialog: the rail stays visible, and leaving the view returns to the previously active task. Nothing here is URL-routed, because tasks are not URL-routed either. The body is the admin-enabled catalog with the five states and copy already in [Connectors](#connectors).
- Skills stay in the composer menu, because picking one inserts `/name ` into the draft: it is a writing action, not a place.
- Why not the right pane: the pane is per task (Desktop · Files · Terminal, closed on start, remembers its tab), while a connector applies to tasks started next, which is what this document already says.

### Agent accounts move to user settings

The **Sign in to \<Agent\>** card renders above the conversation whenever the active agent needs sign-in. The same agent's account state is then reachable only by opening a task that uses it, and a task that needs sign-in shows an account form in the middle of a conversation.

- The sidebar footer (today the Workspace popover) gains a settings icon button that opens **Settings**, another center-pane view. Its first section is **Account**: the signed-in name and email from the guest's `identity.json`, **Open admin** for an admin (a cross-origin link to the portal's `/admin/`), and **Sign out** as a `POST /_loftbox/logout` form, because a GET would let any link sign the user out. The section is absent when the guest reports no account, so an older guest renders no empty frame. **Agent accounts** follows it: one row per agent on `user` sign-in, with its label, its state (Not signed in · Signing in… · Signed in), and its own methods as actions.
- The card body moves there unchanged: methods, the sign-in terminal at `/auth/<agent>/terminal`, the device-code link and code, the pending prompts, and **Sign in again**. The vault is unaffected.
- A task whose agent needs sign-in no longer renders the card. It shows one line above the composer, `Sign in to <Agent> to continue`, with a `Sign in` action that opens Settings → Agent accounts with that agent in view, and the rail carries the same reason in Needs you. A task started before sign-in resumes by itself when the agent reports signed in.
- Vault create and unlock stay automatic and invisible from the `agents` frame wherever the user is, because that is storage, not a decision.
- Gateway agents are not listed: they use the workspace's key, and the section says so in one muted line instead of showing them as signed in.

### Shell shape

```text
+-----------------------+------------------------------------+
| ✎ New task      [v]   | Tabs: Task · file · Settings …     |
| ⌕ Search tasks        |                                    |
| Needs you   (●)       | (route body)                       |
| Working     (◌)       |                                    |
| Recent      (●)       |                                    |
| Settled (N)           |                                    |
| --------------------- |                                    |
| Workspace · ⚙         |                                    |
+-----------------------+------------------------------------+
```

- Nav rows match `New task` and `Search tasks`: 32 px, `rounded-lg` on hover, active row `bg-hover text-ink`, 16 px `text-ink-subtle` icon, 13 px label.
- The footer keeps its fixed `h-10` footprint and its popover content (status, the desktop's browser, storage, Reconnect) and adds the settings icon button.
- Below 1024 px the drawer holds the same rail, nav rows and footer entries included.
- Keyboard: the nav rows come before the footer in tab order; opening one moves focus to its heading, and leaving it returns focus to the row that opened it, after selecting the previously active task.
- The tab strip gains a non-file tab for the open route (`Settings`), which is not remembered per task and does not add to a task's file tabs.

### Changes in this round

| Area | Change |
| --- | --- |
| `workspace/src/views/sidebar.tsx` | footer settings button |
| `workspace/src/views/settings.tsx` (new) | Settings view and its Agent accounts section, rendering `SignInCardBody` as a section row |
| `workspace/src/views/sign-in.tsx` | card extracted from the task view; a one-line sign-in notice replaces it there |
| `workspace/src/app.tsx` | route state for Settings, tab strip entry, focus return |
| `workspace/src/views/tools-menu.tsx` | connectors removed from the composer menu |
| `shared/src/ui/icon.tsx` | the `settings` gear path |
| `workspace/test/` | route, focus-return and notice tests |
| `PRODUCT.md` §7.5 | the shell description and where each of the two lives |
| `DESIGN.md` §5 | the rail diagram and nav-row standards above |

### Changes in this round (desktop control state)

| Area | Change |
| --- | --- |
| `shared/src/api/desktop.ts` | `DesktopApi.viewerUrl(control, attempt)`, and the `loftbox/desktop/control` parent message with its phase type |
| `desktop/src` | the viewer reports `held` / `refused` / `watching` to its parent, and its caption names the desktop |
| `workspace/src/views/side-pane.tsx` | the Desktop header follows this tab's viewer, never `/status` |
| `workspace/src/app.tsx` | `desktopWanted` / `desktopAttempt` / `desktopControl` in place of the mirrored lock |
| `workspace/src/views/sidebar.tsx`, `cards.tsx` | **Desktop browser** and the browser inside the desktop, in place of **Browser** |
| `workspace/test/`, `desktop/test/` | the parent message contract and the pane's three control states |
| `PRODUCT.md` §7.5, `DESIGN.md` §5 and §7 | per-tab control, and Desktop as the one name |
