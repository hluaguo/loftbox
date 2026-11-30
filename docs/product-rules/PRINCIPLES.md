# Product and UX Principles

Loftbox is a private AI workplace for organizations: a general-work AI workspace backed by an isolated Linux VM per active user, a pass-through model gateway, and [ACP](https://agentclientprotocol.com) agents (`loft-agent`, Claude Code, Codex, and custom ACP backends). [STRATEGY.md](STRATEGY.md) defines the intended customer and commercial direction. These principles govern product scope, interaction design, and architecture alongside [PRODUCT.md](../../PRODUCT.md).

---

## 1. Serve Real Work, Pursue Excellence

Products start from what users need to accomplish and absorb the complexity of connection and setup. Value is measured by finished work—deliverables, verified computer actions, and time saved—not by capability showcases, prompt boxes, or feature count.

Every extra screen, unnecessary wait, or redundant click is unfinished work. No `/wake` wall before opening the workspace, no forced download just to read a report, and no idle desktop viewer claiming half the screen on a blank task.

### Feature Gate

Before proposing or implementing a new capability, answer all seven questions:

1. **What real work does it help the user accomplish?**
2. **Does it increase the configuration or comprehension barrier for ordinary users?**
3. **Does it solve a general workspace/connection problem, or a specific individual or organizational workflow?**
4. **Should it be owned by Core, a Skill, or a Plugin / MCP App? Why?**
5. **If rich interaction is required, should it be rendered as a sandboxed HTML deliverable or MCP App rather than a Core view?**
6. **How does it preserve task continuity across browser tabs, window sizes, and idle VM sleeps?**
7. **Can the user clearly inspect status, scope of impact, and results, and stop or redirect the work at any moment?**

If any question cannot be answered clearly, finish the product design before writing code.

---

## 2. Absorb Complexity, Leave Control to the User

The default experience reflects product judgment; controls expand on demand. Users can understand progress, steer direction, stop execution, or take over the browser at any time without learning VM slots, TAP networking, or ACP internals.

- **Silent when normal:** A healthy VM, active connection, and idle tasks show no persistent chrome, badges, or pulsing dots. Surface infrastructure status only when a delay occurs or user action is required, and never let dynamic banners cause lists to jump.
- **Auto-recover instead of manual retry:** Transient WebSocket drops, idle VM wakeups, and cleared budget/rate windows recover automatically on window focus, tab return, or next user action. Do not make users click "Recheck" or append `"Please try again"` to errors.
- **Evidence-grounded errors:** Every error names what failed, the affected scope, and the concrete next step (such as a `Retry-After` reset window, a blocked hosted tool, or an admin policy limit).
- **Working language:** Speak in terms of *Tasks*, *Files*, *Deliverables*, *Browser*, and *Approvals*—never slots, TAP interfaces, `loftd`, or JSON-RPC methods.
- **Risk-proportional disclosure and secret-safe boundaries:** Consequential actions require clear intent preview, stop controls, and recovery. Third-party credentials and OAuth tokens enter only through Desktop takeover or ACP `authenticate`—never through model context, chat history, session transcripts, or gateway logs (enforcing [PRODUCT.md](../../PRODUCT.md) §1 P2 and P7).

---

## 3. Multi-Surface Continuity and Upstream Non-Degradation

Task, permission, and deliverable semantics stay identical across browser tabs, window sizes, and VM sleep/wake cycles. The web apps are for a computer ([DESIGN.md §6](../design-rules/DESIGN.md#6-interaction-focus-keyboard--motion)).

- **Single durable timeline:** `loftd` logs prompts and `session/update` events to `/var/lib/loft/sessions/<id>.jsonl`. Reloading or attaching from another tab replays the same history and settles pending approvals deterministically (first answer wins).
- **Upstream GUI, never a degraded wrapper:** Loftbox contains agents at the infrastructure boundary (per-tenant VM, per-agent UNIX user, gateway budgets, egress proxy, Cua gate). Do not stack extra confirmation prompts on top of deterministic user clicks (such as attaching or dropping a file, clicking a suggestion, or opening a deliverable) or restrict capabilities that agent policy and `PRODUCT.md` already allow.
- **Explicit capability degradation:** Third-party ACP agents are first-class peers. When an agent lacks an optional ACP capability (such as `loadSession`), degrade explicitly (keep history readable and offer a direct *"Continue in a new task"* action) rather than failing silently or pretending continuity exists.
- **Capability parity:** Workspace resources the user can inspect or modify (workspace files, desktop browser, terminal) must remain equally discoverable and usable by configured agents within their policy tier.
- **Background work survives UI folding:** Settling or folding a completed/background task out of the active sidebar view never pauses, cancels, or deletes running agent work or a routine's reminders; new approvals, errors, or completions bring the task back into view.

---

## 4. Clear Division of Labor

Capabilities scale cleanly only when boundaries stay strict:

| Layer | Owns | Does Not Own |
| --- | --- | --- |
| **Core** (`loftbox`, `loftd`, `web/*`) | Identity, VM slot tenancy, gateway/egress governance, ACP client runtime, deliverable & file preview, desktop streaming & takeover, terminal, approval surface, and shared UI primitives | Vertical business workflows, industry templates, hardcoded domain data, or per-team integrations |
| **Agents** (`loft-agent`, Claude Code, Codex, ACP agents) | Reasoning loop, context management, tool selection, compaction, and model switching | Host billing/keys, egress policy, or bypassing VM/user containment |
| **Skills** (`AGENTS.md`, scripts, playbooks) | Natural-language workflows, domain checklists, formatting standards, and repeatable routines across tasks | Custom Core UI chrome |
| **Plugins & MCP Apps** | Vertical data connectors, external SaaS integrations, and rich sandboxed interactive mini-apps exchanging structured state/intent with agents | Bypassing Loftbox permission cards, egress rules, or origin isolation (P8) |

Anything a Skill or MCP App can handle cleanly must stay out of Core. Core accepts only general-purpose primitives that serve ordinary tasks across every tenant.
