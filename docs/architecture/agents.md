# Agents

Every agent speaks ACP v1 over stdio, and `loftd` is the only ACP client: the browser never talks to an agent, and an agent has no listener. The behaviour is recorded in `PRODUCT.md` §7.4, the protocol mapping in §7.5. The browser-facing envelope, the capability choices and every known deviation from the spec are in [acp.md](acp.md).

## Process model

The guest module declares one systemd socket per configured agent, `loft-agent-<name>.socket` on `/run/loft/agents/<name>.sock` (mode 0600, owner `loftd`, `Accept=yes`). Each connection starts `loft-agent-<name>@.service` as user `agent-<name>`, cwd `/var/lib/loft/workspace`, stdin and stdout the socket, stderr the journal. `loftd` opens one connection per agent on first use and multiplexes every session of that agent over it. If the process exits, in-flight turns fail and the next use reconnects.

The environment comes from `/run/loft/agents/<name>.env`, rendered by `loft-setup`: the gateway URL and tenant key, `LOFT_MODELS_FILE`, `LOFT_DEFAULT_MODEL`, `LOFT_WORKSPACE`, and `HTTP_PROXY`/`HTTPS_PROXY` carrying that agent's egress identity token. Agent names are validated by a Nix assertion (`[a-z][a-z0-9-]{0,15}`, not `guest` or `terminal`), and `defaultAgent` must name one of them.

## `loftd`'s client

| Path | Purpose |
|---|---|
| `internal/guest/acp/conn.go` | newline-delimited JSON-RPC: pending calls by id, one goroutine per inbound request, close fails all pending |
| `internal/guest/acp/manager.go` | agents, sessions, prompts, permissions, config options, authenticate, reconnect |
| `internal/guest/acp/ws.go` | the browser bridge (`/acp/ws`) |
| `internal/guest/acp/store.go` | session logs in `/var/lib/loft/sessions/<id>.jsonl` |
| `internal/guest/acp/signin.go`, `vault.go` | sign-in terminals, URL elicitation, the sign-in probe, and the encrypted home |
| `internal/guest/acp/catalog.go`, `import.go` | discovering an agent's own saved sessions (`session/list`) and importing one on first open |
| `internal/guest/acp/archive.go` | session inventory and the backup ZIP for the portal |
| `internal/guest/acp/protocol.go` | ACP types |

`initialize` declares `protocolVersion: 1` with the `fs` and `terminal` client capabilities off: agents read files and run commands themselves, in their own unit's sandbox. `session/new` sets `cwd` to the workspace and passes the computer MCP server plus every connector in `services.loftbox.guest.connectors`, all as stdio MCP servers. `session/request_permission` is broadcast to every tab attached to the session and the first answer wins; with no tab attached it waits and the turn stays busy.

Each session log is JSONL: a header line carrying `{agent, agentSessionId, title, created}` and the `configOptions`/`modes`/`models` the agent returned, then one line per prompt, `session/update`, title change, config change and turn result. `session/attach` replays it and then streams live, without asking the agent, so reattaching works for any agent. A turn on a reconnected connection is different: `loftd` calls `session/load` first, and an agent that does not advertise `loadSession` cannot continue a session it no longer holds.

## `loft-agent`

`agent/src`: `main.ts` (the `acp` subcommand), `acp.ts` (protocol), `agent.ts` (native Pi lifecycle, model preparation and approval hooks), `respond.ts` (one model call with its retries), `compaction.ts` (where to cut and what to carry over), `config.ts` (environment), `models.ts` (models from `LOFT_MODELS_FILE`), `catalog.ts` (model capabilities from pi-ai), `store.ts` (`node:sqlite`), `tools/` (`shell`, `fs`, MCP discovery and Office builders), `confined/` (the only allowed path into `node:fs`). Provider wire formats, caching and thinking blocks are pi-ai's job. The pinned Pi agent SDK owns the turn loop, argument validation, event stream and tool scheduling; Loftbox supplies the context compaction, gateway-safe stream adapter, prompt, tools and approvals. See [pi-harness.md](pi-harness.md) for the design.

A connector message over 16 MiB closes that connector. A result from an MCP tool is refused above 1 MiB of text, or above 4 MiB of all content with image data counted as the base64 it arrives as: no content is truncated, the tool returns an error that states the measured size and tells the model to write the output to a file in the workspace and reference its path, and the turn continues. Without it `computer_screenshot` could put a multi-megabyte PNG in one `session/update`, and a line over `loftd`'s 16 MiB limit closes the agent's connection.

**Compaction** cuts at a user message when one is near the recent messages it keeps, and otherwise before an assistant message, so a tool result always follows its call. After a cut inside a prompt the first visible message is the summary followed by that prompt, verbatim. The kept messages are appended again with zero usage, because their old usage described the longer context and their cost is already counted on the hidden copies. Tool results are clipped in the summary request when the older part alone is large, so a result bigger than the window cannot block the session.

**Retries** are in the stream adapter, not in the turn loop or pi-ai (`maxRetries` stays at its default of 0): pi-ai would retry the gateway's own `429` budget refusals, which carry `X-Loftbox-Gateway-Error`.

**MCP discovery** uses two stable tool declarations regardless of connector count. `tools/mcp-discovery.ts` keeps definitions outside the model context, gives a paginated search or the exact schema, and refuses uninspected or invalid calls before the approval hook. The SQLite fingerprint is scoped to a task, server and tool; reloading unchanged definitions retains discovery, not approvals against a refreshed connector snapshot. The actual server/tool identity and validated arguments determine permission scope and display. Existing third-party agents still receive the original ACP servers.

**Office files** use the same catalog under `loft-office`. The local builders in `tools/office` convert structured input into real editable documents, workbooks and presentations; the file reader extracts bounded OOXML text or cells without executing formulas or fetching external relationships. Atomic no-clobber writes go through `Workspace`. The native event projection carries the output path as an edit location, so the current file-delivery UI works unchanged.

**Model capabilities** come from pi-ai, and the model list does not. `LOFT_MODELS_FILE` says which models the tenant may use and where they are; `catalog.ts` loads pi-ai's data for the providers in that list only and adds what each listed model can do. It is the one file `loftbox-guard/no-provider-literal` lets read `providers/*.models`, and it carries `compat` settings by name because some change who answers: `allowedFallbackModels` asks the provider to use another model. `catalog.test.ts` fails when a pi-ai bump adds a provider the table lacks.

## `loft-claude`

`claude/src`: `main.ts` (serves ACP; `--cli` runs the real `claude` with the terminal attached, for sign-in), `acp.ts` (protocol), `session.ts` (a task: turns, approvals, stop, release), `runner.ts` (one SDK query and its options), `updates.ts` and `tools.ts` (SDK messages to `session/update`), `permissions.ts`, `prompt.ts`, `models.ts`, `config.ts`, `process.ts` (the only place a process starts), `confined/` (the only place a file is read).

`loftd` is Go and the Agent SDK is a Node library, so ACP on stdio stays as the pipe between them. What is gone is the third-party adapter in the middle: which SDK options are used, how a turn ends and what the user sees are decided here. The session model follows `ClaudeAdapterV2` in [T3 Code](https://github.com/pingdotgg/t3code) (MIT): one streaming-input query per task, live model and mode changes, T3's permission decisions, interrupt then close, and release when idle.

- **Sign-in mode is `LOFT_GATEWAY_KEY`.** Present means `gateway`: models from `LOFT_MODELS_FILE`, no hosted web tools, cost reported. Absent means `user`: models from the account, sign-in methods offered.
- **A turn ends on `session_state_changed: idle` after its `result`**, with a ten-second fallback. `result` alone is not the end, and a `result` whose origin is a background task's follow-up is not this turn's. `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` turns the signal on.
- **Streamed text comes from `stream_event`, everything else from whole messages.** A whole message repeats streamed text, so the repeat is dropped by message id. A message carrying `error` is held back and becomes the turn's failure, not a reply.
- **`result` in a failed turn says why in text.** `[ede_diagnostic]` lines are the CLI's own and are removed; an HTTP status missing from the text is added, because the UI matches `429`.
- **Updates sent before `loftd` knows the session are dropped** ([acp.md](acp.md)), so connector failures wait for the first prompt, and commands are announced shortly after `session/new` and again with the first prompt.
- **A resumed conversation that is missing** ends the query with `No conversation found with session ID`; it is opened again under a new id.
- **A live model change is written to the transcript as `/model`**, and an interrupted turn as `No response requested.` Replay hides both.

`claude/test` drives the real ACP server with a scripted SDK query, so it needs no binary. `loftdev smoke agents` runs the packaged agent with the real binary.


## Loft-codex

The [Codex app-server adapter](codex.md) is the first-party replacement for the Codex ACP package. `codex/src/process.ts` owns the app-server process, `acp.ts` owns the ACP connection and native thread identity, `session.ts` owns turns and configuration, `updates.ts` projects item and usage events, `models.ts` handles model discovery, and `accounts.ts` handles the provider's own account operations. The package uses the pinned native CLI, preserves its home and thread IDs, and does not read credentials. `codex/test` drives the ACP adapter against a scripted native peer; `loftdev smoke agents` also exercises the packaged binary through the fixture gateway.

## Adding an agent

Set `services.loftbox.guest.agents.<name>` with `package`, `command`, `env`, `policy` and `signInHosts`; the operator decides what is installed, the admin decides at runtime which tenants may use it and how it signs in. The portal computes that agent's egress identity token at bind and writes `agents.json` into the config share, and `loft-setup` renders the env file. Profiles for Claude Code and Codex live in `examples/agents/`.

## Traps

- `busy` is an in-flight `session/prompt` call. An agent that never answers keeps `busy` true and the VM alive, because idle stop requires `busy=false`; `session/cancel` ends the turn only when the agent replies.
- A connection close fails pending calls and clears `busy`, so a crashed agent recovers on the next use. A hung one does not.
- `conn.go` refuses an agent line over 16 MiB (`MaxLineBytes`) by closing that agent's connection, and `ws.go` closes a browser tab that falls 2048 messages or 8 MiB behind ([acp.md](acp.md#traps), [guest.md](guest.md)).
- Tool output is capped at 64 KiB by the agent's shell tool and at 256 KiB by an `fs` read (an image up to 4 MiB of base64), an MCP result over 1 MiB of text or 4 MiB of content is refused instead of truncated (`loft-agent` above), and the model can set a per-command timeout with no default ceiling.
