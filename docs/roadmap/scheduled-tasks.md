# Scheduled tasks

**Priority:** 1 (potential value) · **Status:** Reminder foundation implemented; unattended execution exploratory

## Outcome

The user can delegate recurring work, such as preparing a weekly report from sales spreadsheets every Monday morning, without opening Loftbox and prompting an agent each time. Today an already-started task can outlive the browser tab, but an idle workspace stops and does not start new tasks on a schedule ([PRODUCT.md §4.2](../../PRODUCT.md#42-vm-lifecycle)).

## Implemented foundation

Routines currently save instructions and once, daily or weekly reminders in the tenant volume. They survive VM sleep and sign-out; users can mark a due reminder handled, inspect reminder history, or prepare a normal task draft. No reminder wakes a VM or submits a prompt automatically.

The intended standing authorization has no time-based expiry: it persists until the user pauses or deletes the routine, or the admin suspends the tenant. This is a future execution policy, not a change to the current eight-hour interactive login. IdP removal alone is not yet a revocation signal.

## Cold workspaces

A tenant's MicroVM is not always running. A scheduler running only inside that guest would miss every occurrence while it was stopped; keeping every guest warm would defeat Loftbox's shared slot and idle-stop model.

With the Loftbox host online, a host-side scheduler could request the tenant's normal workspace wake at the due time and dispatch the task once `loftd` is ready. That time is an earliest start, not a promise of execution at the exact minute: a cold boot takes time, and when all slots are occupied the task must queue. If the physical host is offline, nothing can run until it returns.

This also limits which agents can run unattended. A gateway-backed agent can receive its ordinary key on bind. A subscription-backed agent's credential vault cannot be unlocked after a cold boot without the user's browser-held key. Some app connections may likewise need a person to sign in again. An unattended run must not weaken these credential boundaries or skip ordinary approvals.

## First release (candidate)

- Create a routine from a natural-language request or an existing task. Review and confirm its instruction, selected agent, model, approval mode, time zone and schedule (once, daily or weekly).
- When an occurrence is due and the host is available, wake the tenant's workspace using the existing capacity and lifecycle rules. Show queued or delayed runs honestly. Run the work as an ordinary ACP task with its own history, results and files. Each occurrence links back to its routine.
- Show the next run, previous runs and their outcomes. Let users edit, pause, resume, run now or stop an active run. Reuse the existing **Needs you** state for approvals and other blockers; closing a tab is not cancellation.
- Start with gateway-backed agents. Agents using their own subscriptions require a browser-held key to unlock their credential vault after a VM restart; unattended runs must not weaken that boundary.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Reports, recurring document reviews and preparation that otherwise need repeated prompts. |
| Setup | A short schedule confirmation, not cron syntax or an always-on machine to maintain. |
| General scope | Scheduling and execution are general; what a routine does is the user's instruction or a skill. |
| Ownership | Core owns durable scheduling, VM wake and run state. ACP agents execute the work, and skills/connectors supply its domain logic. |
| Presentation | A simple routine view and the existing task timeline; rich results use existing deliverable previews or MCP Apps. |
| Continuity | Schedule and run state survive browser closure, VM sleep and host restarts. The host coordinates wake and timing; task instructions, files and transcripts stay in the tenant workspace. |
| Control | Visible next run and run history, ordinary task approval and Stop controls, and explicit pause/edit/resume. |

## Evidence and future design decisions

A development-host experiment with one slot, a stub provider and a 15-second idle timeout observed a roughly nine-second cold boot, normal capacity queueing, completion of a file-read task after its client disconnected, and result replay after the next boot. The authenticated client simulated dispatch; it did not demonstrate unattended authorization. An unanswered approval held the slot beyond the idle timeout. These are local measurements, not production latency guarantees. Do not introduce always-warm VMs.

Define the scheduling data and host-to-guest coordination, missed occurrences during host downtime, handling of time-zone changes, and recovery after an interrupted dispatch. An occurrence must not be silently dispatched twice or repeatedly retried when its previous outcome is unknown. Resolve how unattended work awaiting approval interacts with capacity and the existing busy/idle policy. The intended authorization lifetime is indefinite until user stop or administrator suspension; any future execution design must preserve revocation and admission checks. Existing tenant suspension, model entitlements, budgets and egress policies still apply. Notifications can arrive in a subsequent release; runs remain discoverable in the workspace in the meantime.

## Done when

- A routine starts while its workspace is stopped and no browser tab is open, completes as a normal task, and leaves a readable result on the next visit.
- Restarting or reconnecting does not lose the routine or create duplicate runs.
- A blocked or failed run has an honest outcome, and a paused routine or suspended tenant does not start further scheduled work until eligible.
- The workspace can return to its existing idle sleep once no work is running.
