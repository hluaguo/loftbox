# ACP

There are two hops. Between `loftd` and each agent it is ACP v1 over a Unix socket: JSON-RPC 2.0, one call or notification per line. Between the browser and `loftd` it is a WebSocket whose messages are our own, smaller envelope. `loftd` is the only ACP client; the browser never speaks ACP and never reaches an agent. This page is the contract for the second hop, and the record of where the first hop leaves the spec. The process wiring is [agents.md](agents.md) and [guest.md](guest.md); the product behaviour is `PRODUCT.md` §7.4 and §7.5; the spec pages are listed at the end.

## Process and trust map

| Peer | Transport | Who may speak |
|---|---|---|
| browser → `loftd` | WebSocket `GET /acp/ws` on the workspace origin (`internal/guest/loftd/server.go`), behind Caddy, which adds `X-Loftbox-Tenant` and `X-Loftbox-Key`; `loftd` checks both before routing (`server.go`) | either side sends whenever it likes on the open socket |
| `loftd` → agent | one Unix stream connection per agent to `/run/loft/agents/<name>.sock` (`internal/guest/acp/manager.go`), newline-delimited JSON-RPC (`internal/guest/acp/conn.go`) | `loftd` sends the requests; the agent sends `session/update` notifications and `session/request_permission` requests |
| agent process | systemd socket `loft-agent-<name>.socket`, `Accept=yes`, one process per connection, socket as stdin/stdout, running as `agent-<name>` | nothing else: it answers on the socket systemd handed it, and the browser cannot reach it |

The socket is ACP's stdio transport with a socket in place of a pipe: same newline framing, same rule that nothing but ACP goes over it. One connection carries every session of that agent, keyed `(agent, agentSessionId)` (`manager.go`). The connection's own read loop hands the `*Conn` to the notify, request and close callbacks (`conn.go`), so no other goroutine holds the handle that `handleConnClose` compares against: a peer that closes while the dial is still returning is recorded as that connection, instead of closing a handle the manager never registered. `TestPeerThatClosesAtDialDoesNotRaceTheConnection` dials a socket that closes on accept 200 times and is clean under `-race`. A browser socket watches at most one session at a time: `session.attach` and `session.new` unsubscribe it from whatever it watched before (`manager.go`, `ws.go`). Only the attached session's detailed updates are sent to the socket. All sockets receive task-summary changes for newly created sessions, turn starts and finishes, and pending or resolved permissions.

`initialize` declares (`manager.go`):

```json
{
  "protocolVersion": 1,
  "clientCapabilities": {
    "fs": { "readTextFile": false, "writeTextFile": false },
    "terminal": false,
    "auth": { "terminal": false }
  },
  "clientInfo": { "name": "loftd", "version": "1.0.0" }
}
```

Why: `fs/*` and `terminal/*` would make `loftd` the process performing an agent's file and shell work, outside that agent's own unit and outside the workspace boundary it already runs inside as `agent-<name>`. Agents read files and run commands themselves. `auth.terminal` is `true` only for agents configured with `signIn = "user"`, because that is the only method type that can reproduce an interactive login; a gateway agent's credential is the tenant key in its environment. Agents on `user` sign-in are also offered `"elicitation": {"url": {}}`, which is how `loft-codex` offers device-code sign-in. `loftd` declines form-mode elicitations and any URL that isn't `https` on one of the agent's `signInHosts`, and runs `authenticate` off the socket's read loop, because the answer to the elicitation arrives on the same socket. A terminal method doesn't go through `authenticate` at all: the browser opens `GET /auth/<agent>/terminal?method=<id>`, which runs the agent's own command with that method's `args` and `env` as `agent-<name>` (`internal/guest/acp/signin.go`), and when it exits 0 `loftd` drops its connection to the agent, reconnects, and proves the credential with one discarded `session/new` before it sends every tab `authenticated` with `ok` from that probe and a fresh `agents` frame. An exit other than 0 reports `ok: false` without a probe, and a failed probe reports `ok: false` and keeps `needsSignIn` set. For agents advertising `agentCapabilities._meta.loftboxAccount`, loftd checks `_loftbox/account/read` instead of creating a probe session. `account.refresh`, `account.logout` and `account.cancel` invoke the corresponding fixed extension methods only on a user-sign-in agent with an open vault. Account metadata and usage updates are sanitized and published in the `agents` frame, not the session log. Both capabilities are pinned by `TestInitializeCapabilitiesAndLazyStatus` (`internal/guest/acp/acp_test.go`).

Capabilities the spec defines and we do not send: `plan`, `session.notices`, `session.compaction`, `subagents`, `session.configOptions.boolean`. The spec says an omitted capability means unsupported, so a conforming agent must not send `plan_update`, `plan_removed`, `notice`, compaction updates, subagent updates, or `type: "boolean"` config options to `loftd`. `ClientCapabilities` (`internal/guest/acp/protocol.go`) has no field for any of them, so they could not be advertised without a code change.

`session/new` passes stdio MCP servers only. The first is always the desktop (`cmd/loftd/main.go`). The command is `loftd` itself, from `-self` or `os.Executable()` (`cmd/loftd/main.go`), and the gate port is `addr.CuaGatePort` (`internal/shared/addr/addr.go`):

```json
{
  "name": "computer",
  "command": "/path/to/loftd",
  "args": ["computer-mcp", "-gate", "http://127.0.0.1:8001"],
  "env": []
}
```

So every agent gets `computer_*` tools behind the same gate, takeover lock and action log as the browser's desktop (`guest.md`, Cua gate). After it come the connectors the operator declared in `services.loftbox.guest.connectors`, which `loftd serve -connectors` reads from a JSON file and passes with their command and arguments. None comes from the browser. `cwd` is the workspace root. There is no `/acp/ws` message that reads a file, runs a command or talks to an agent: those are `/files/`, `/terminal/ws` and the ACP connection.

## The `/acp/ws` envelope

One JSON object per text frame. Non-JSON gets `{"type":"error","message":"invalid json"}` (`ws.go`); an unknown `type` gets `{"type":"error","message":"unknown message type"}` (`ws.go`). Every field below is in `wsClientMsg` (`ws.go`) or `wsServerMsg` (`ws.go`); all are optional except `type`, and `sessionId` is accepted as an alias for `id` wherever an `id` is used (`targetID`, `ws.go`).

The browser supplies a unique `requestId` for creation, attachment, prompt and config actions. Rejected actions echo their operation, target and request id when present. A failed creation may additionally identify `auth-required` or `vault-locked`. A sign-in RPC failure returns its detailed error to the requester and a failed authentication event to other tabs, including a tab that restored the pending sign-in after reconnect.

### Browser → `loftd`

| `type` | Other fields | Effect | Answer |
|---|---|---|---|
| `sessions.list` | — | every stored session and every discovered native one (`historyPending`), newest first; also refreshes discovery in the background, which sends another `sessions` | `sessions`, or `error` |
| `session.new` | `agent`, `title`, `requestId` | create a session on that agent (default agent if `agent` empty) and attach this socket to it | `session`, or `error` |
| `session.attach` | `id`/`sessionId`, `requestId` | attach this socket to an existing session and replay its log | correlated `session`, replayed updates and turns, pending permissions, then `replay.done`, or `error` |
| `prompt` | `id`, `content`, legacy `prompt`, `requestId` | start a turn | correlated `turn` with `status: started`, or `error` |
| `cancel` | `id` | ask the agent to stop the turn | nothing on success; `error` with `id` otherwise |
| `permission` | `id`, `requestId`, `optionId` or `outcome` | answer one permission request | `permission.resolved` to every tab, or `error` |
| `config` | `id`, `configId`, `value`, `requestId` | set one session config option | correlated `config.result` or `error`; attached clients also receive the config update |
| `authenticate` | `agent`, `methodId` | run the agent's `authenticate` method (user sign-in agents only, not `type: "terminal"` methods, which run at `/auth/<agent>/terminal`) | `authenticated`, then `agents`, or `error` with `agent` |
| `elicitation` | `requestId`, `action` (`accept`, `decline` or `cancel`) | answer an `elicitation`; the first answer from any tab wins | nothing on success; `error` otherwise |
| `vault.create`, `vault.unlock`, `vault.reset` | `agent`, `key` | create, unlock, or replace the encrypted `HOME` of an agent on `user` sign-in ([byo-subscription.md](byo-subscription.md#the-vault)); `key` is 43 characters of base64url | `vault` to this tab on failure and to every tab on success, then `agents` to every tab either way |

```json
{ "type": "sessions.list" }
{ "type": "session.new", "agent": "loft", "title": "Q3 numbers" }
{ "type": "session.attach", "id": "9f2c1a4b8d3e" }
{ "type": "session.attach", "sessionId": "9f2c1a4b8d3e" }
{ "type": "prompt", "id": "9f2c1a4b8d3e", "content": [{ "type": "text", "text": "summarise sales-q3.csv" }] }
{ "type": "prompt", "id": "9f2c1a4b8d3e", "content": "summarise sales-q3.csv" }
{ "type": "prompt", "id": "9f2c1a4b8d3e", "prompt": [{ "type": "text", "text": "legacy shape" }] }
{ "type": "cancel", "id": "9f2c1a4b8d3e" }
{ "type": "permission", "id": "9f2c1a4b8d3e", "requestId": "a1b2c3d4e5f60708", "optionId": "allow_once" }
{ "type": "permission", "id": "9f2c1a4b8d3e", "requestId": "a1b2c3d4e5f60708", "outcome": { "outcome": "cancelled" } }
{ "type": "config", "id": "9f2c1a4b8d3e", "configId": "model", "value": "claude-sonnet-4-5" }
{ "type": "authenticate", "agent": "claude", "methodId": "subscription-login" }
```

`content` accepts three shapes in this order (`parsePromptBlocks`, `ws.go`): a JSON array of ACP `ContentBlock`s, a JSON string (wrapped as one `{ "type": "text", "text": ... }` block), or, when `content` is absent, the legacy `prompt` array. Anything else is `{"type":"error","id":...,"message":"invalid prompt content"}`. An empty result is rejected by the manager with `empty prompt` (`manager.go`). The browser should send the array form; the other two exist for the harness and older clients.

`permission` is forgiving on purpose (`ws.go`): `optionId` alone becomes `{ "outcome": "selected", "optionId": ... }`; an `outcome` object is used as given; neither becomes `{ "outcome": "cancelled" }`, so a bare `{ "type": "permission", "requestId": ... }` denies. `optionId` values are whatever the agent advertised — `loft-agent` sends `allow_once`, `allow_always`, `reject_once`, `reject_always` (`agent/src/acp.ts`), and other agents send their own.

`config` carries `value` as a string only (`ws.go`, `protocol.go`), so a boolean config option cannot be set from the browser today. When `configId` is `mode` and the session has modes but no config options, `loftd` calls the older `session/set_mode` and synthesises a `current_mode_update` (`manager.go`).

### `loftd` → browser

| `type` | Fields | When | Solicited? |
|---|---|---|---|
| `agents` | `defaultAgent`, `agents[]` | first frame after the socket opens (`ws.go`), after `authenticate` (`ws.go`), and after every `vault.*` message (`vault.go`) | unsolicited |
| `sessions` | `sessions[]` | answer to `sessions.list`; an empty list is always an array | yes |
| `session` | `id`, `session`, `configOptions`, `modes`, `models`, `busy`, `requestId`, `replay` | creation reply or the header of an attachment replay | yes |
| `session.summary` | `id`, `summary` | a newly created session or pending permission in a different attached session | unsolicited |
| `replay.done` | `id`, `requestId` | end of the requested attachment replay | yes |
| `update` | `id`, `update`, `at`, `replay` | a live or replayed ACP update | both |
| `permission` | `id`, `requestId`, `toolCall`, `options[]` | the agent asked for permission (`manager.go`), or one is still pending on attach (`ws.go`) | both |
| `permission.resolved` | `id`, `requestId`, `outcome`, `summary` | an answered or cancelled permission request, live or replayed | both |
| `turn` | `id`, `status`, `stopReason`, `error`, `busy`, `summary`, `requestId`, `at`, `replay` | live start/end sent to all tabs, or a recorded turn boundary in history; the live start echoes the prompt request id | both |
| `config.result` | `id`, `requestId`, `configId`, `configOptions` | a config change succeeded | yes |
| `error` | `id`, `agent`, `message`, `operation`, `requestId`, `configId`, `code` | a client action was rejected, distinct from a recorded turn failure | yes |
| `authenticated` | `agent`, `methodId`, `ok` | `authenticate` finished and its `session/new` probe succeeded, or a sign-in terminal exited 0 and its probe succeeded; `ok: false` for a non-zero exit or a failed probe, with `needsSignIn` kept and `authMethods` still in the frame. Sent to every tab, followed by `agents` (`signin.go`) | unsolicited |
| `elicitation` | `agent`, `requestId`, `message`, `url`, `accepted` | an agent on `user` sign-in sent `elicitation/create` in URL mode with an `https` URL on its `signInHosts`; every tab sees the request, including its accepted state if browser completion is still pending after reconnect | unsolicited |
| `elicitation.done` | `agent`, `requestId` | the agent sent `elicitation/complete`, the answer wasn't `accept`, the agent connection closed, or authentication finished | unsolicited |
| `vault` | `agent`, `ok`, `code`, `message` | a `vault.*` message finished; `code` is `wrong-key`, `exists` or `absent` when the helper said so (`vault.go`) | yes on failure, to every tab on success |

Every `vault.*` message ends in two frames: the `vault` reply and a fresh `agents` frame. Only the tab that asked gets the `vault` reply on failure; a success goes to every tab. The `agents` frame follows either way and goes to every tab, because the vault is guest-wide state that every tab has to act on: a tab that loses a create race is told `exists` with no state of its own to fall back on, and a tab that is merely watching has to learn that the vault is now open. The workspace UI therefore drives the vault from `agents` (`web/workspace/src/state/workspace.ts`), not from the outcome of its own request.

```json
{ "type": "agents", "defaultAgent": "loft", "agents": [
  { "name": "loft", "label": "Loft", "signIn": "gateway", "ready": true, "connected": true, "default": true,
    "authMethods": [] }
] }
{ "type": "sessions", "sessions": [
  { "id": "9f2c1a4b8d3e", "agent": "loft", "title": "Q3 numbers",
    "created": "2025-02-11T09:14:02.113Z", "updated": "2025-02-11T09:31:40.907Z", "busy": false }
] }
{ "type": "session", "id": "9f2c1a4b8d3e",
  "session": { "id": "9f2c1a4b8d3e", "agent": "loft", "agentSessionId": "6b1e…", "title": "Q3 numbers",
               "created": "2025-02-11T09:14:02.113Z", "updated": "2025-02-11T09:14:02.113Z" },
  "configOptions": [{ "id": "model", "name": "Model", "category": "model", "type": "select",
                      "currentValue": "claude-sonnet-4-5",
                      "options": [{ "value": "claude-sonnet-4-5", "name": "Loft Everyday", "description": "General work" }] }],
  "busy": false }
{ "type": "update", "id": "9f2c1a4b8d3e", "update": { "sessionUpdate": "agent_message_chunk",
  "content": { "type": "text", "text": "Revenue grew 6.4%" } } }
{ "type": "permission", "id": "9f2c1a4b8d3e", "requestId": "a1b2c3d4e5f60708",
  "toolCall": { "toolCallId": "call_1", "title": "shell", "kind": "execute", "rawInput": { "command": "ls" } },
  "options": [{ "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" },
              { "optionId": "reject_once", "name": "Deny", "kind": "reject_once" }] }
{ "type": "turn", "id": "9f2c1a4b8d3e", "status": "started", "busy": true }
{ "type": "turn", "id": "9f2c1a4b8d3e", "status": "finished", "stopReason": "end_turn", "busy": false }
{ "type": "turn", "id": "9f2c1a4b8d3e", "status": "cancelled", "stopReason": "cancelled", "busy": false }
{ "type": "turn", "id": "9f2c1a4b8d3e", "status": "error", "error": "acp rpc -32603: Internal error: 429: rate limit reached", "busy": false }
{ "type": "error", "id": "9f2c1a4b8d3e", "message": "session is busy" }
{ "type": "error", "agent": "claude", "message": "agent \"claude\" uses \"gateway\" sign-in, not user authenticate" }
{ "type": "authenticated", "agent": "claude", "methodId": "subscription-login", "ok": true }
```

Field shapes come from `AgentStatus` (`manager.go`), `SessionSummary` (`manager.go`), `SessionMeta` (`internal/guest/acp/store.go`), `PermissionPrompt` (`manager.go`). `SessionMeta.agentSessionId` is the agent's own session id; it is not a credential and the browser has no use for it except debugging. `configOptions`, `modes` and `models` are the agent's `session/new` result passed through as raw JSON — `models` is our own extension, no ACP method defines it (`protocol.go`). Each option of a `select` is `{value, name, description?}`: the picker labels the choice with `name`, keeps `description` as its second line, and sends `value` back (`selectChoices` in `web/workspace/src/views/conversation.tsx`, `ChoiceSelect` in `web/shared/src/ui/select.tsx`). `loft-agent` puts the gateway model id in `value` and the admin's display name in `name` (`agent/src/acp.ts`), so the picker is a choice between names and the id only appears when no name is set; an agent that advertises its own models keeps its own names, which `loftd` passes through untouched. `ready` is a socket `stat`, `connected` is "a connection has been established and not closed" (`manager.go`); `authMethods` stays empty until the first connection to that agent. `needsSignIn` is set on an agent on `user` sign-in when `session/new` or `session/prompt` fails with ACP's auth-required error (`-32000`), cleared by the next success, a successful `authenticate` or a sign-in terminal exiting 0, and every change is broadcast as a fresh `agents` frame.

`update` is an ACP `SessionUpdate` object, unchanged, so the union is `@agentclientprotocol/sdk`'s: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `plan_removed`, `available_commands_update`, `current_mode_update`, `config_option_update`, `usage_update`, and the variants loftd will never deliver because it advertises no capability for them.

## Session lifecycle

**Create.** `session.new` calls `session/new` on the agent with `cwd` and the MCP servers (`manager.go`), generates our own 12-byte hex id, writes the log header with the agent's `configOptions`/`modes`/`models`, registers a live session, subscribes the socket (`manager.go`, `ws.go`), and sends one `session`. The `title` in the request is ours: ACP `session/new` has no title field, so it goes to the log and into `sessions`, never to the agent. If the title is empty, the first text block of the first prompt becomes it, whitespace-collapsed and cut at 60 runes (`manager.go`), recorded as a `meta` log line (`store.go`). The requester learns the id from the correlated `session` reply. Other sockets get `session.summary`.

**Attach.** `session.attach` reads the session JSONL, rebinds the subscriber, and queues the replay under the manager lock. The frames arrive in this order:

1. `session` with `requestId` and `replay: true` — metadata, current configuration and current busy state;
2. logged updates, turn boundaries, permission prompts and their outcomes in log order, each marked `replay: true` with its recorded timestamp in `at`;
3. each currently outstanding permission request, unmarked by replay;
4. `replay.done` with the attachment's `requestId`;
5. subsequent live frames.

Attach never calls the agent's `session/load` for a session Loftbox already logged; that method is used lazily only when an action needs the session on a fresh agent connection. The one exception is a discovered native session: its first attach loads the agent's history into a new log once, atomically, and then replays it like any other (`adoptNative` in `import.go`). The notifications it replays are dropped while the load is in flight. The browser clears the view on the replay header, uses its configuration and busy state as authoritative, and renders historical stops and failures from the recorded turn boundaries. Replayed completion frames do not mark a task unread or dispatch queued prompts. Historical permission prompts display their logged decision; an old unanswered prompt does not become actionable unless it is also in the outstanding set. Returning to a previously opened task reattaches whenever the socket was watching a different task.

**Prompt.** `prompt` rejects an empty prompt, an invalid `content` shape, and a busy session — the last with `{"type":"error","id":...,"message":"session is busy"}` (`manager.go`). Otherwise, in this order:

1. the turn is marked busy and the title is derived if it was empty;
2. a recorded live `turn` with `status: "started"`, `busy: true`, and the prompt request id;
3. one recorded `update` with `sessionUpdate: "user_message_chunk"` per prompt block — the browser must not echo its own prompt locally;
4. the agent's `session/update`s, each logged and broadcast as `update`;
5. `session/request_permission`s, each broadcast as `permission` and left pending until answered;
6. one `turn` with `busy:false` (`manager.go`).

| `turn.status` | `stopReason` | `error` | Meaning |
|---|---|---|---|
| `started` | — | — | turn running, `busy: true` |
| `finished` | the agent's `end_turn`, `max_tokens`, `max_turn_requests` or `refusal` | — | turn over normally |
| `cancelled` | `cancelled` | — | the agent honoured `session/cancel` |
| `error` | — | the failure text | the turn failed |

`loft-agent` returns `end_turn`, `cancelled`, `max_tokens` (the model hit its output limit) and `max_turn_requests` (`LOFT_MAX_STEPS`); a cancel ends the turn as `cancelled` whether it lands during the model stream, between chunks, or while a tool runs (`agent/src/acp.ts`). A failure is a JSON-RPC `-32603` whose **message** carries the text, so `turn.error` reads `acp rpc -32603: Internal error: 429: …`: `loftd` formats an ACP error from its code and message and drops `data` (`internal/guest/acp/protocol.go`), and the detail is load-bearing, because the UI's limit copy matches `429`, `rate limit` and `quota` in that text (`web/workspace/src/state/workspace.ts`). `session/load` replays each stored tool call at its final status, so a turn cancelled while the model was still emitting a tool call comes back `failed` rather than `in_progress` with no terminal update (`agent/src/acp.ts`).

**Queueing** is the browser's job and does not exist in `loftd`. A second prompt while a turn runs is an error. The app queues in the view and dispatches only on a live successful turn completion after synchronization. A failed or cancelled turn leaves the queue visible for the user to send explicitly. A rejected config or action never ends the turn. Structured question cards are optional metadata: the default agent does not produce them, and a reply to such a card is an ordinary next prompt, possible only after the current turn ends.

**Cancel.** `cancel` sends the ACP `session/cancel` notification and, before that, resolves every pending permission of that session to `cancelled` locally (`manager.go`). Pending permission cancellations are broadcast immediately; the turn ends only when the agent replies, which is why a cancel produces a `turn` with `status: "cancelled"` only after the agent has caught up, and never if the agent hangs. A second `cancel` is harmless. Cancelling does not unqueue anything, because the server holds no queue.

**Busy.** `busy` is "a `session/prompt` call is in flight" (`manager.go`). It is true from step 1 to step 6, and is carried on `session` and every `turn` frame. It is also `SessionSummary.busy` and `/status`'s `busy` (`internal/guest/loftd/server.go`). There is no standalone `busy` message; `OnBusy` exists in the manager but is not wired in the daemon (`cmd/loftd/main.go`). A closed agent connection fails the pending call, so the turn ends as `error` and `busy` goes false; a hung agent leaves `busy` true forever and, because the guest's idle stop requires `busy=false`, keeps the VM alive (`agents.md`). Not every message counts as user input for the idle clock: `session.new`, `prompt`, `cancel`, `permission`, `config` and `authenticate` do; `sessions.list` and `session.attach` do not (`ws.go`).

**Teardown.** `Manager.Close()` (`manager.go`) refuses new turns and waits for the running ones, so a caller can remove the session directory the moment it returns. Under the manager lock it sets the closed flag, which makes `StartPrompt` answer `acp manager closed` (`manager.go`); it then waits for every in-flight turn goroutine (`manager.go`), and closes each agent connection and waits for its read loop (`conn.go`), the goroutine that writes `session/update` lines. Once it returns, nothing the manager started can still write a session log. The wait is not a cancel: an in-flight `session/prompt` still ends with its own `turn` frame, and the context the manager was created with is what ends it early. `newTestManager` calls it in `t.Cleanup`, before `t.TempDir`'s removal runs (`acp_test.go`). Without it, `TestWSAcceptsAPromptLargerThan32KiB` failed every few hundred runs with `TempDir RemoveAll cleanup: unlinkat .../sessions: directory not empty`: the prompt goroutine's turn append recreated the log between `RemoveAll`'s unlink of the file and its rmdir of the directory. `TestCloseWaitsForThePromptTurn` holds the guarantee (`teardown_test.go`).

## Conformance gaps

One row per mismatch or missing feature. The web column cites `web/workspace/src/state/workspace.ts` and `web/shared/src/api/protocol.ts`, which `loftdev lint` typechecks and `loftdev check` tests along with the rest of `web/workspace` (`cmd/loftdev/lint.go`, `cmd/loftdev/check.go`).

| Topic | ACP spec says | `loftd` does | Web client does today | Action |
|---|---|---|---|---|
| `session/new` title | `session/new` takes `cwd`, `mcpServers` and optional `additionalDirectories`/`systemPrompt`; there is no title. Titles belong to `session/list`'s `SessionInfo` and to the `session_info_update` update (session-setup, prompt-turn) | accepts `title` on our own `session.new` (`ws.go`) and stores it in the log header (`store.go`), passing nothing to the agent (`manager.go`); derives one from the first prompt when empty (`manager.go`); never sends `session_info_update` | derives one from the first prompt (`workspace.ts`) and sends it with `session.new` (`workspace.ts`); shows whatever the `session` frame carries, falling back to `New task` when the title is empty (`workspace.ts`) | keep the title client-side; add `session_info_update` handling only when an agent starts sending titles, since `loft-agent` keeps its titles to itself |
| `session/new` result fields | `NewSessionResponse` is `sessionId` plus optional `configOptions` and `modes`; `models` is not ACP (schema, session-config-options, session-modes) | keeps `models` as an extension (`protocol.go`) and forwards all three on `session` (`ws.go`) | types the whole envelope (`protocol.ts`) and seeds the config controls from `session.configOptions` (`workspace.ts`), but leaves `modes` and `models` as `unknown` and unused (`protocol.ts`) | type `modes` if an agent uses the legacy mode API; `models` is ours to define or drop |
| `session/load` vs log replay | with `loadSession`, the client calls `session/load` and the agent replays history as `session/update`s before the response (session-setup) | replays its own JSONL on `session.attach` and calls `session/load` only when a prompt or config needs the session on a fresh agent connection (`manager.go`); the notifications replayed during that load are dropped, not forwarded (`manager.go`) | reattaches for history and never expects a load (`workspace.ts`) | none for the browser; treat `session.attach` as the only history source |
| turn status vs stop reason | ACP ends a turn with a stop reason; there is no start notification or status vocabulary | logs and broadcasts explicit start and end boundaries with timestamps, summary and outcome | displays error and cancellation outcomes in history, queues only on live successful completion | preserve the distinction between envelope status and ACP stop reason |
| `authenticated` and `agents` shape | `initialize` returns `authMethods`; `authenticate` is a request with `methodId`; terminal auth is a launch-and-reconnect flow (initialization, authentication) | `AgentStatus` is `name`, `label`, `signIn`, `ready`, `connected`, `default`, `authMethods` (`manager.go`); `agents` on open and after authenticate (`ws.go`); `authenticated` is `agent`, `methodId`, `ok` (`ws.go`); `authenticate` is refused unless `signIn == "user"` (`manager.go`); `authMethods` is empty until the first connection (`manager.go`) | decodes `defaultAgent` into `default` and keeps `signIn`, `ready`, `connected` and `authMethods` (`protocol.ts`, `workspace.ts`); marks the named agent connected on `authenticated` (`workspace.ts`); `SignInCard` (`web/workspace/src/views/sign-in.tsx`) shows when the active agent is on `user` sign-in and `needsSignIn`; it sends `authenticate` for agent methods, opens `/auth/<agent>/terminal` for terminal methods, shows `elicitation` links, and restarts a task that was waiting for sign-in | nothing to do for gateway agents |
| busy signalling | no such concept; the client knows because it is waiting on its own `session/prompt` | busy on `session` and `turn` (`ws.go`), on `SessionSummary` (`manager.go`), and in `/status` (`server.go`); no global push, `OnBusy` is unwired (`cmd/loftd/main.go`) | takes initial busy from `session` (`workspace.ts`) and keeps `SessionSummary.busy` in step with `turn.status` (`workspace.ts`, helper `workspace.ts`), so the indicator survives a reconnect | do not wait for a `busy` message; there is none |
| permission outcome shapes | the client answers selected option or cancelled; pending requests must be cancelled on turn cancellation | accepts both outcome forms; the first answer wins and the resolved outcome is broadcast to every tab | tracks actual resolution and closes stale approval cards; cancel delegates pending cancellation to loftd | use current permission prompts after replay |
| config option narrow forms | config options can be select or advertised boolean; setters return complete config options | accepts string values, supports legacy mode fallback, sends authoritative config updates and correlated result | applies an optimistic select value while a request is pending and rolls back on rejection | boolean values still require typed protocol support |
| usage and cost | `usage_update` with `used`, `size` and optional `cost{amount,currency}`, cumulative for the session (prompt-turn) | passes the agent's update through untouched (`manager.go`); synthesises nothing | keeps only the latest update per view (`workspace.ts`), correct because the values are cumulative | none; render `cost` only when present |
| `plan_removed` | `plan` and `plan_removed` require the client's `plan` capability; without it the agent MUST use `plan`; `plan_removed` names a `planId` (agent-plan) | advertises no `plan` capability (`manager.go`, `protocol.go`), so a conforming agent sends neither; `loft-agent` sends no plan update at all | handles `plan` by replacing the checklist and `plan_removed` by clearing it (`workspace.ts`) | dead handling until something produces plans; if plans arrive later, advertise the capability and use `plan_update` with `planId` |
| available commands scope | `available_commands_update` lists the slash commands of one session, sent after the session exists and again when they change (slash-commands) | forwards it unchanged, with no per-session or per-agent filtering | stores it per agent and per view (`workspace.ts`), a scope ACP does not define | key commands by session; `loft-agent` sends none, so the feature has no producer yet |
| cancelling an in-flight permission | pending requests must be answered with cancelled before cancelling a turn | resolves requests and broadcasts resolution before notifying the agent | closes the approval immediately on resolution, then records turn cancellation when acknowledged | no extra browser permission-cancel message needed |
| reconnect and attach | new agent connection starts with initialize and session/load | new browser socket is a bare subscriber; live manager state survives and JSONL is the history | rejects disconnected sends; on reconnect requests summaries and atomically replays the active task, retaining but not automatically dispatching queued work | keep replay frames separate from live outcomes |
| error surface | JSON-RPC errors are code plus message | rejected browser actions identify operation and request; failed agent turns are recorded as turn errors | reports action errors separately, keeps queue and running state on config failure, and keeps the new-task draft until prompt acceptance | preserve server failure text and correlate replies |

## What the client must send first

`loftd` pushes `agents` as the first frame. The browser waits for a live socket before sending requests; actions are never buffered by the transport.

1. Send `sessions.list` for the authoritative session list, including background busy and permission state.
2. Send `session.attach` for the active id, or `session.new` for a new task, including a unique request id. An attachment is complete at the matching `replay.done`; a creation is acknowledged by the matching `session`.
3. Send a prompt only when synchronized and that task is not running. Keep the new-task draft until its correlated `turn.started` acknowledges acceptance; send a second prompt only after the first has ended.
4. To stop, send `cancel`. The manager cancels pending permissions and only the agent's completion ends the turn.
5. After a reconnect send `sessions.list` and then attach the active task. A replay is history, not an instruction to dispatch work; a queue left idle after an offline completion waits for the user's explicit next action.

## Traps

- **An agent line is capped at 16 MiB, and the cap is enforced while reading.** `MaxLineBytes` (`conn.go`) is read through `readLine` (`conn.go`), which accumulates into a buffer whose capacity never exceeds `MaxLineBytes+1` and refuses at the chunk that would cross it, so an oversized line is never in memory whole.
- **The read used to be unbounded.** `bufio.Reader.ReadBytes('\n')` buffered a whole line before the JSON decoder saw it: one 20 MiB `session/update` cost the guest 83960480 bytes of allocation, and a `computer_screenshot` result carrying a multi-megabyte base64 PNG is a realistic producer.
- **Over the limit is a disconnect, not a hang.** The connection fails the way a read error does (`conn.go`): in-flight calls get `acp agent "loft": message too large (limit 16777216 bytes)`, one `acp message over limit` warning goes to the journal with the agent and the limit, and `onClose` runs, so the UI sees the agent disconnect instead of a turn waiting on a line the guest is still reading. A line at the limit and a 15 MiB line are delivered intact, an 8 MiB base64 screenshot fits, and `TestAgentLineOverTheLimitClosesTheConnection` and `TestAgentLinesUpToTheLimitAreDelivered` hold both sides. The 16 MiB is `loftd`'s number, not ACP's: an agent that legitimately needs a longer line needs a larger cap here.

## Sources

| URL | Taken from it |
|---|---|
| https://agentclientprotocol.com/protocol/v1/overview | JSON-RPC model, request vs notification, the three-phase flow |
| https://agentclientprotocol.com/protocol/v1/initialization | `initialize` shape, version negotiation, client capabilities (`fs`, `terminal`, `auth.terminal`, `plan`, `session.*`), omitted-means-unsupported, `agentCapabilities.loadSession`, `authMethods` |
| https://agentclientprotocol.com/protocol/v1/authentication | `authMethods` on initialize, `authenticate`/`methodId`, terminal auth as launch-and-reconnect |
| https://agentclientprotocol.com/protocol/v1/session-setup | `session/new` and `session/load` params/results, load replay ordering, `cwd` semantics, MCP stdio servers, absence of a title field |
| https://agentclientprotocol.com/protocol/v1/prompt-turn | the update variants table, turn lifecycle, `usage_update`, `StopReason` values, cancellation rules and the client's duty to answer pending permissions |
| https://agentclientprotocol.com/protocol/v1/tool-calls | `session/request_permission` params, `RequestPermissionOutcome` shapes, `PermissionOptionKind`, tool statuses |
| https://agentclientprotocol.com/protocol/v1/session-config-options | `configOptions` shape, grouped selects, boolean gating, `set_config_option` params/result, `config_option_update`, relation to modes |
| https://agentclientprotocol.com/protocol/v1/session-modes | `SessionModeState`, `session/set_mode`, `current_mode_update` |
| https://agentclientprotocol.com/protocol/v1/agent-plan | `plan` vs `plan_update`/`plan_removed`, the `plan` capability gate |
| https://agentclientprotocol.com/protocol/v1/slash-commands | `available_commands_update`, session scope, commands run as prompt text |
| https://agentclientprotocol.com/protocol/v1/error | error codes and when to use them |
| https://agentclientprotocol.com/protocol/v1/transports | stdio framing, one message per line, nothing else on the stream |
| https://agentclientprotocol.com/protocol/v1/schema | `NewSessionResponse` fields, `StopReason`, `RequestPermissionOutcome`, `PermissionOption`, `SessionUpdate` union |
| https://agentclientprotocol.com/protocol/v1/security | ACP does not sandbox the agent; agent-authored strings and paths are untrusted; an intermediary can read and change every message |
