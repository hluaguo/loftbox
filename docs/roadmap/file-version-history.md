# File version history

**Priority:** 6 · **Status:** Proposed

## Outcome

A user can inspect earlier versions of a document and recover a good version after an unwanted edit, whether work was performed by an agent or directly in the workspace. This makes iterative document work more trustworthy.

Today the workspace exposes current files through `/files/*`. Agents, the terminal and the desktop can also write directly to the shared workspace directory ([PRODUCT.md §7.1–7.2](../../PRODUCT.md#71-image)). A history feature must account for those writes rather than infer every change from agent tool messages.

## First release

- Open **Version history** from a workspace file or deliverable. List retained revisions and timestamps, with task attribution when it is known rather than guessed.
- Preview a prior revision, compare text versions or download a previous binary document.
- Restore a previous revision as a new change that preserves the current revision in history. Present a clear outcome for a file which has been changed since the user opened its history.
- Cover the workspace documents users and agents edit, not provider credentials, agent homes, system files or external websites.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Correct unwanted changes to reports, spreadsheets and other work products without asking an agent to recreate lost content. |
| Setup | Automatic history within documented storage limits, accessed from the existing Files and deliverable views; no Git knowledge required. |
| General scope | File revision and recovery, independent of the domain or selected agent. |
| Ownership | Core owns actual workspace revision capture, retention and restore. Agents may explain changes or help revise a document but are not the source of truth for history. |
| Presentation | A file-specific history view uses the existing preview components, with text comparison where appropriate. No source-control dashboard. |
| Continuity | Revisions live with the tenant's persistent workspace and survive VM sleep and browser changes. |
| Control | Users can inspect and select a revision before restoring it, keep the current version recoverable, and see storage or history limitations. |

## Decisions before implementation

Choose a capture mechanism and prove its coverage for direct file writes, renames and deletions as well as API writes. Define revision granularity, concurrent edits, retention and disk accounting so version storage does not silently consume the tenant's volume. Restore operations must use the same workspace path confinement as other `loftd` file operations. Version history is not an off-host backup or a promise to undo external actions; [operator backups](../../PRODUCT.md#11-deployment) remain a separate responsibility.

## Done when

- Representative documents edited through the API, an agent, the terminal or desktop have accurate retained revisions within the documented coverage.
- A user can preview and restore an earlier revision after reconnecting or rebooting the workspace, including recovering the version replaced by the restore.
- Concurrent changes cannot be silently lost, and retention and storage limits are visible rather than presenting unavailable versions as restorable.
