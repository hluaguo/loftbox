# Projects

**Priority:** 5 · **Status:** Proposed

## Outcome

Knowledge work often lasts longer than one conversation. A user can keep the tasks, relevant files and working instructions for an ongoing project together, instead of repeating background information or searching through unrelated tasks.

Loftbox currently has one shared workspace directory per tenant ([PRODUCT.md §7.1](../../PRODUCT.md#71-image)). A project is organisation within that workspace, not a new tenant, machine or security boundary.

## First release

- Create, name and describe a project, with optional persistent working instructions and references to its relevant files or folders.
- Start tasks in a project, associate existing tasks with one, and see its task history and files. Ordinary ungrouped tasks remain possible.
- Give the selected agent the relevant project context at task creation using an agent-neutral mechanism. Let the user inspect and change that context instead of assuming the agent has remembered every conversation.
- Rename or archive a project without silently deleting its underlying tasks or files.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Keep recurring reporting, research or document work organised across multiple conversations. |
| Setup | Optional project creation with a name and context; a normal task remains one click away. |
| General scope | A personal grouping of tasks, files and instructions, not repository or industry-specific project management. |
| Ownership | Core owns grouping and context selection. The agent uses that context, while skills and connectors supply domain workflows and data. |
| Presentation | A simple project overview and existing task/file views; rich project-specific dashboards remain deliverables or MCP Apps. |
| Continuity | Project membership, references and instructions persist in the tenant workspace across browsers and VM restarts. |
| Control | Users can inspect context, move tasks, edit instructions and archive a project without stopping ongoing work or unexpectedly deleting files. |

## Decisions before implementation

Decide whether project files are references to existing workspace paths, a designated folder, or both; define how movements and missing files are represented and how context is supplied consistently to ACP agents. Do not imply file isolation that the shared workspace does not provide. Collaboration across tenants, repository/worktree management and a separate VM per project are outside the first release.

## Done when

- Two tasks in one project can reuse its selected instructions and files without the user re-entering them.
- Moving, renaming or reopening a project preserves its relationships and does not lose task history.
- A user can still create unrelated tasks, and archiving a project does not cancel work or delete documents.
