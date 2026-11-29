# Notifications

**Priority:** 4 · **Status:** Proposed

## Outcome

Users can leave Loftbox while agents work, then return when a task finishes, fails or needs their attention. This matters for manually started tasks as well as [scheduled tasks](scheduled-tasks.md).

The workspace already has attention-first task ranking, pending approval summaries and unread-result marks. These are the source of the notification experience, not a second definition of whether a task needs a person.

## First release

- Notify for meaningful transitions: approval or answer needed, completion and failure. Let the user choose which notifications to receive and mute them.
- Keep **Needs you** and unread tasks as the in-workspace destinations. A notification opens the corresponding task through normal sign-in and workspace entry, rather than providing a separate approval mechanism.
- Deliver notifications through at least one channel that works when the workspace tab is closed. A browser notification while a tab is hidden can be an earlier step, but is not equivalent to closed-tab delivery.
- Keep ordinary progress quiet; do not notify for every tool call or duplicate event replay.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Leave long-running work unattended without missing an approval or completed deliverable. |
| Setup | Opt in to a supported notification channel and manage preferences in Settings. |
| General scope | Task lifecycle and attention, independent of what a specific agent is doing. |
| Ownership | Core owns notification events, preferences and delivery; agents continue using ACP task and permission events. |
| Presentation | Concise alerts link to the existing conversation and approval surfaces. No standalone workflow-specific dashboard. |
| Continuity | Read/attention state follows the tenant across tabs and reconnects. Delivery is not dependent on a persistent guest VM or open browser tab. |
| Control | Users can mute alerts, see their resolved task state on return and respond, redirect or stop from the normal task view. |

## Decisions before implementation

Choose the closed-tab channel (such as Web Push or email), the durable event and read-state model, and subscription lifecycle. Keep tenant content on the workspace origin: notification delivery should carry only the minimal event information and an authenticated route back to the task, not prompts, documents, tool arguments or credentials. Define deduplication across reconnects and multiple browser tabs, and what happens when the underlying approval is resolved before an alert is opened.

## Done when

- Closing the tab during work does not prevent opted-in completion, failure or attention alerts.
- Replaying a timeline or opening another tab does not send the same alert again.
- The notification opens the correct authorised task, including after VM sleep, and shows its current state even if another tab has already resolved the request.
