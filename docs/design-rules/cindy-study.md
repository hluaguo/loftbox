# Cindy UX Study

What Loftbox takes from [Cindy](https://github.com/makecindy/cindy) (studied at `39078fc3`, 2026-11-28), what it changes, and what it leaves out. Cindy is a desktop agent shell built around coding harnesses (Claude Code, Codex, Pi). Loftbox is a general-work desk for people who are not developers. We keep the interaction model and drop the developer parts.

Rules that follow from this study live in [DESIGN.md](DESIGN.md) §4–§7. This page records the reasons. The second round, covering the right pane, computer, files, connectors, admin permission, skills and artifacts, is in [workspace-pane-and-extensions.md](workspace-pane-and-extensions.md). Cindy read next to Orca and T3 Code, and what Loftbox adopts or rejects across all three, is in [../architecture/ades.md](../architecture/ades.md).

---

## What makes Cindy feel good

1. **The work collapses and the result stays.** A turn shows a one-line work header ("Working… 12s", then "Worked for 1m 12s"). While it runs, it previews the latest five steps. When it finishes, it folds away. The reply and the files the turn made stay in view.
2. **Every state has a quiet, specific place.** The plan is a pill above the composer ("Step 2 of 5"). Queued messages sit in a panel above the composer. Interruptions are a single row. Errors are a neutral card with one real next action. Nothing jumps or flashes.
3. **You never have to wait to speak.** Typing while the agent works queues the message, and it sends when the turn ends. Typing while an approval is pending declines the approval and redirects the agent in one step.
4. **The task list is sorted by who has to act next**, not by date: *Needs you*, then *Working*, then the rest. A dot shows the reason, and nothing else on the row is decorated.
5. **Home is a composer with a few ideas under it.** A suggestion is a quiet pill row. Clicking one fills the composer so you can edit it, and hovering previews it as the placeholder. "Show more" brings other ideas.
6. **The chrome stays out of the way.** Gray layers, 1 px hairlines, pill controls and no card shadows. Colour is used only for state (see [token-decision-table.md](token-decision-table.md)).

## Adopted

| Cindy pattern | Cindy source | Loftbox component |
| --- | --- | --- |
| Work group: live elapsed ticker, latest-5 preview, folds when done, chevron after the label, guide rail on the left | `chat/WorkGroupBlock.tsx`, `chat/activityRowChrome.ts` | `WorkBlock` in [activity.tsx](../../web/workspace/src/views/activity.tsx) |
| Activity rows: 16 px icon slot, truncated label, fixed 18 px chevron slot, 8 px radius, hover lift; a row expands only when it has details | `chat/AgentActionRow.tsx` | `ToolRow` / `ThoughtRow` |
| Plain step counts when no duration is known ("Read 1 file, visited 2 pages") | `chat.workGroup.exploration.*` strings | `summarizeWork()` |
| Assistant turn: avatar column with no bubble; user message in a bordered `raised` bubble on the right | `AssistantMessage.tsx`, `UserMessage.tsx` | `Turn`, `UserMessage` in [conversation.tsx](../../web/workspace/src/views/conversation.tsx) |
| Hover action bar under a reply (Copy → Copied) | `chat/MessageActionBar.tsx` | `ReplyActions` |
| Files created in a turn grouped in one card, with type tag, kind and "Show N more" | `chat/GeneratedFilesCard.tsx` | `Deliverables` |
| Plan pill above the composer | `new-chat/PinnedPlanPanel.tsx`, `chat.planPill` | `PlanPill` |
| Pending-message queue above the composer | `chat/PendingQueueBubble.tsx`, `new-chat/PendingQueuePanel.tsx` | `QueuePanel` plus the `queue` field in [workspace.ts](../../web/workspace/src/state/workspace.ts) |
| Composer card: `+` attach on the left, approval mode beside it, model and a round send button on the right, files dropped or pasted anywhere on the card | `new-chat/ComposerCard.tsx`, `SendButton.tsx` | `Composer` |
| Jump-to-latest chip when scrolled up | `chat/JumpToBottomChip.tsx` | `Conversation` with `useStickToBottom().pinned` |
| Home suggestion rows that fill the composer, preview on hover, and offer "Show other ideas" | `features/cc-agent/HomeSuggestionList.tsx` | `Welcome` |
| Attention-first task sections and status dots | `product-rules/task-inbox.md`, `sidebar/AttentionDot.tsx` | `Sidebar` (`Needs you` / `Working` / `Recent`) |
| Silent when healthy; status only on demand | `core-product-principles.md` | `WorkspaceFooter` popover |

## Adapted for general work

| Cindy | Loftbox | Why |
| --- | --- | --- |
| "Changed N files · Review · Undo" turn card backed by git | "File(s) from this reply" with Open and Download | Users don't have git. Their outcome is a document they want to open, not a diff to review. |
| Coding verbs ("Ran tests", "Type-checked", "Inspect repository") | Plain verbs ("Read", "Searched", "Visited N pages", "Updated N files") | The audience isn't technical (see [PRINCIPLES.md](../product-rules/PRINCIPLES.md) §2). |
| Suggestions about the user's own computer ("Clean up my computer") | Knowledge-work suggestions (brief, chart, email, action items, pricing check) | The agent works in a sandboxed workspace, not on the user's machine. |
| Task inbox with Later / Done, snooze menus, and pinned and teammate rows | Three automatic sections; nothing to file or snooze | Snooze and archive need server state we don't have yet. The sorting rule is what matters. |
| Context meter and tok/s readouts in the composer | A warning appears only at 70%+ ("Memory 82% full") | Hide internals unless they are about to affect the user. |
| Ivory light / near-black dark CINDY skin with a red brand accent | Keep the cool-neutral OKLCH ramp and cobalt accent | Already decided on 2026-11-28 (decision log). Cindy's structure transfers without its brand. |
| Inline "Watch" for computer use | A `Watch` pill on the live browser step opens the Desktop tab | Loftbox's desktop is a live VM, so watching is a first-class action (Flow 6). |

## Not adopted

- Multiple harness and model pickers, effort sliders and fast mode. One admin-chosen agent per task; the model select stays only when the agent offers it.
- Worktrees, branches, PR chips, diff panels, rewind and fork. These are developer workflows.
- Teammates ("buddies"), group chat, IM bridges, voice and wallpapers. These are out of scope for Core (see [PRINCIPLES.md](../product-rules/PRINCIPLES.md) §4).
- A message navigation rail and share selection. They can come later if long tasks need them.

## Bugs found while porting

- **Replay could show half a task.** `loftd` (and the scripted test channel) send `update` to every connected tab. The client created a view for any id it heard about, so a tab that opened a task mid-stream skipped the full replay. The client now applies updates only for tasks it has attached to, and derives "new result" dots from `sessions` busy→idle changes.
- **Answered approvals came back as pending after reload.** The protocol has no "permission resolved" message, so the client now closes any open approval when its turn ends. It shows *Allowed* or *Not allowed* from the tool call's final status, or *No answer needed anymore*.
