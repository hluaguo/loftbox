# Roadmap

Loftbox has the foundations of an isolated, persistent AI workspace: agents, files, a desktop, a terminal, app discovery and admin governance. These proposals extend the private AI workplace described in the [product strategy](../product-rules/STRATEGY.md), helping employees repeat useful work and keep its context and results. The strategy’s deployment and validation milestones take precedence over this feature ranking.

This directory contains proposals, in priority order, not promises of dates or descriptions of shipped behaviour. [PRODUCT.md](../../PRODUCT.md) remains the source of truth for what exists. Each proposal answers the [feature gate](../product-rules/PRINCIPLES.md#1-serve-real-work-pursue-excellence) and records the first useful release, boundaries and acceptance criteria. Resolve its remaining design decisions and update the product and design rules when implementing it.

## Shipped agent foundations

The [native Pi harness, progressive MCP discovery and Office tools](../architecture/pi-harness.md) form the default agent work runtime. These are available without installing a plugin or connecting a provider account beyond the existing gateway. See [PRODUCT.md §7.4](../../PRODUCT.md#loft-agent) for the implemented tool catalog and approval behavior.

## Priorities

| Priority | Feature | Outcome | Status |
|---|---|---|---|
| 1 | [Scheduled tasks](scheduled-tasks.md) | Delegate work that starts even when Loftbox is closed. | Reminder foundation implemented — unattended execution exploratory |
| 2 | [Connected apps](connected-apps.md) | Connect existing work accounts and use their data without manual connector setup. | Proposed |
| 3 | [Reusable skills](reusable-skills.md) | Save a successful way of working and reuse it in a new task. | Proposed |
| 4 | [Notifications](notifications.md) | Know when work finishes, fails or needs a decision without watching a tab. | Proposed |
| 5 | [Projects](projects.md) | Keep related tasks, files and instructions together over time. | Proposed |
| 6 | [File version history](file-version-history.md) | Inspect and undo changes to workspace documents. | Proposed |

The order expresses potential product value, not a committed implementation sequence. Scheduled tasks are especially dependent on cold workspace wake, available slots and unattended agent credentials; investigate those constraints before committing to the feature. Do not require every tenant to keep a warm VM just to support a schedule. Connected apps and reusable skills are useful independently and can ship first while scheduling remains exploratory. Notifications complement scheduled and manually started background work, and projects and file version history improve the continuity and recoverability of longer-running work.

## Not now

- A visual workflow builder: instructions and reusable skills should cover ordinary repeatable work without a programming surface.
- Complex multi-agent orchestration: make individual tasks and recurring work reliable before adding coordination.
- Custom dashboard layouts: preserve the focused workspace; use sandboxed HTML deliverables and MCP Apps for rich domain-specific interaction.
- A proprietary agent framework: retain ACP as the agent boundary.

Existing agreed behaviour is not a new roadmap feature. In particular, [zero-interstitial workspace entry](../product-rules/userflows.md#flow-1--sign-in-and-zero-interstitial-workspace-entry) remains an unfinished part of the sign-in flow.
