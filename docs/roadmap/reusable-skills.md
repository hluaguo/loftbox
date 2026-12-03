# Reusable skills

**Priority:** 3 · **Status:** Proposed

## Outcome

When a task succeeds, the user can save its useful method as a skill instead of remembering and retyping a long prompt. Examples include preparing a weekly update, checking a document against a checklist or formatting an analysis consistently.

Today the composer and Available tools expose skills provided by the active agent through ACP `available_commands` ([PRODUCT.md §7.5](../../PRODUCT.md#75-workspace-ui)). This proposal adds user-owned reusable instructions while preserving those upstream skills.

## First release

- From a task or reply, offer **Save as skill**. Draft a name, purpose, editable instructions and any variable inputs; let the user review what is saved. Save the method, not the entire conversation, its credentials or private source data.
- Find personal skills in the current Skills and connectors experience alongside agent-provided skills, with clear ownership. Edit or remove a saved skill.
- Selecting a personal skill fills a new task's composer with its instructions and prompts for any needed input. No task starts just because a skill was selected or saved.
- Use a plain, portable instruction format for personal skills. Continue using the active agent's native commands where offered, and make unavailable agent-specific capabilities explicit.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Repeat a proven workflow, preserve quality standards and avoid rebuilding context. |
| Setup | Save from successful work and edit readable instructions, without writing a script or learning a workflow builder. |
| General scope | Reusable methods for arbitrary tasks; the instructions are not a Loftbox-owned domain template. |
| Ownership | Core owns personal skill storage, discovery and selection. The skill owns the method; the selected ACP agent executes it. |
| Presentation | Extend existing skill discovery and the composer. Complex interactive results still belong in deliverables or MCP Apps. |
| Continuity | Personal skills live in the tenant workspace and remain usable across tabs and VM sleep. Agent-native skills retain their original availability rules. |
| Control | Instructions are inspectable and editable before use, and users can remove a skill. Running it uses the existing task approval and stop controls. |

## Decisions before implementation

Choose the skill format, storage, input substitution and the relationship between a saved skill and its later edits. If a scheduled task uses a skill, make clear whether it uses a saved revision or the latest revision. Do not introduce a new proprietary agent protocol simply to run a reusable prompt.

## Done when

- A user saves a useful method from a completed task, edits it and uses it in a different task after reopening the workspace.
- Native ACP skills remain usable and distinguishable from personal skills.
- Saved instructions are reviewable, and using a skill grants no additional permissions or credentials.
