# Native Pi and work tools

Loftbox follows the native Pi integration in Cindy (Apache-2.0, `packages/maker-core/src/agents/pi`, [source](https://github.com/makecindy/cindy)) and T3 Code (MIT, `packages/provider-pi`, [source](https://github.com/pingdotgg/t3code)). Both use the Pi RPC harness. Loftbox uses the underlying pinned Pi agent SDK directly because its ACP process already supplies the lifecycle, model entitlement, filesystem confinement and session store. There is no new subprocess protocol, external model catalog, extension installer or provider credential store.

Pi owns the conversational turn loop, streaming events, argument validation, sequential execution and cancellation. The adapter's request preparation hook supplies the current entitled model and SQLite context (including compaction); the pre-tool-call hook enforces approvals. Gateway-aware retries stay in the model stream adapter rather than retrying an entire turn. ACP updates are projected from the native lifecycle. A stopped or invalid call must not execute, and a truncated model response cannot commit a partially generated document.

## Progressive disclosure

Following Cindy's Pi MCP bridge, two stable local tool schemas expose the catalog. List/search gives paginated names and short descriptions, and a targeted lookup gives the exact schema. Execution resolves the server and tool pair, verifies that the definition was inspected, validates its arguments, and then goes through the normal approval path. A connector name is a namespace, not an authorization token. The model cannot call an arbitrary command or URL through the discovery wrapper. Only the stdio servers supplied by loftd and the built-in Office catalog are present. Search pages contain at most 50 descriptions of 240 characters; full definitions have a 256 KiB limit. An inspected definition's fingerprint is stored per task, server and tool, invalidating disclosure if the definition changes. Connector reattachment also clears previous task-scoped allow/deny choices for that snapshot. Discovery does not execute a tool or wake the desktop. The actual tool identity is preserved in approval scope, titles and replay.

## Work documents

Office generation belongs to the default agent; the workspace owns preview, delivery and download for any agent. The tool design follows Cindy's `packages/lizi-mcps/src/cindy-docs`: structured content instead of arbitrary layout commands, editable OOXML files, a restrained named theme, real spreadsheet numbers and cached formula values, and explicit overwrite. Files are read and saved through the workspace, with bounded input and output. The reserved `loft-office` catalog includes `make_docx`, `make_xlsx`, `make_pptx`, `read_sheet` and `inspect_pdf`. Generation is available without connecting an external app or starting the desktop. `fs` reads ordinary OOXML text or first-sheet data; `read_sheet` selects a worksheet and pages through typed values and cached formulas. The Go guest's bounded `/preview` representation renders escaped text, sheet grids and slide content in a script-free iframe. It does not claim to reproduce document layout or evaluate formulas. The original editable file remains the download.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Reliably finish ordinary tasks, discover relevant work-app capabilities, and produce editable reports, spreadsheets and presentations. |
| Setup | No new setup for users; the default agent includes the runtime and document tools. |
| General scope | The harness, tool catalog and document formats serve tasks across organizations. |
| Ownership | Pi owns execution; Loftbox's agent owns model routing, discovery and document tools. Core owns the existing approvals, file delivery and preview surfaces. |
| Presentation | Use normal task progress and the existing files-from-this-reply card and file preview, not a permanent Office panel or a new plugin installer. |
| Continuity | Keep native Pi-compatible messages in the existing per-task SQLite store, with ACP replay and persisted workspace files. Discovery follows the task's configured servers. |
| Control | Inspect the actual tool and destination, approve or deny mutations, stop a turn, open/download the result or ask the agent to revise it. |

None of these decisions changes P1–P10.
