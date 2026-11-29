# ACP

There are two hops. Between `loftd` and each agent it is ACP v1 over a Unix socket: JSON-RPC 2.0, one call or notification per line. Between the browser and `loftd` it is a WebSocket whose messages are our own, smaller envelope. `loftd` is the only ACP client; the browser never speaks ACP and never reaches an agent. This page is the contract for the second hop, and the record of where the first hop leaves the spec. The process wiring is [agents.md](agents.md) and [guest.md](guest.md); the product behaviour is `PRODUCT.md` §7.4 and §7.5; the spec pages are listed at the end.

## Process and trust map

| Peer | Transport | Who may speak |
|---|---|---|
| browser → `loftd` | WebSocket `GET /acp/ws` on the workspace origin (`internal/guest/loftd/server.go:75`), behind Caddy, which adds `X-Loftbox-Tenant` and `X-Loftbox-Key`; `loftd` checks both before routing (`server.go:64-68`) | either side sends whenever it likes on the open socket |
| `loftd` → agent | one Unix stream connection per agent to `/run/loft/agents/<name>.sock` (`internal/guest/acp/manager.go:715-786`), newline-delimited JSON-RPC (`internal/guest/acp/conn.go:46,179`) | `loftd` sends the requests; the agent sends `session/update` notifications and `session/request_permission` requests |
| agent process | systemd socket `loft-agent-<name>.socket`, `Accept=yes`, one process per connection, socket as stdin/stdout, running as `agent-<name>` | nothing else: it answers on the socket systemd handed it, and the browser cannot reach it |

The socket is ACP's stdio transport with a socket in place of a pipe: same newline framing, same rule that nothing but ACP goes over it. One connection carries every session of that agent, keyed `(agent, agentSessionId)` (`manager.go:76`, `manager.go:800,828`). The connection's own read loop hands the `*Conn` to the notify, request and close callbacks (`conn.go:17-21`), so no other goroutine holds the handle that `handleConnClose` compares against: a peer that closes while the dial is still returning is recorded as that connection, instead of closing a handle the manager never registered. `TestPeerThatClosesAtDialDoesNotRaceTheConnection` dials a socket that closes on accept 200 times and is clean under `-race`. A browser socket watches at most one session at a time: `session.attach` and `session.new` unsubscribe it from whatever it watched before (`manager.go:371-381`, `manager.go:321-328`, `ws.go:223-230`). Prompting a session the socket is not attached to runs the turn but sends its updates elsewhere.

`initialize` declares (`manager.go:767-775`):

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

Why: `fs/*` and `terminal/*` would make `loftd` the process performing an agent's file and shell work, outside that agent's own unit and outside the workspace boundary it already runs inside as `agent-<name>`. Agents read files and run commands themselves. `auth.terminal` is `true` only for agents configured with `signIn = "user"`, because that is the only method type that can reproduce an interactive login; a gateway agent's credential is the tenant key in its environment. Agents on `user` sign-in are also offered `"elicitation": {"url": {}}`, which is how `codex-acp` offers device-code sign-in. `loftd` declines form-mode elicitations and any URL that isn't `https` on one of the agent's `signInHosts`, and runs `authenticate` off the socket's read loop, because the answer to the elicitation arrives on the same socket. A terminal method doesn't go through `authenticate` at all: the browser opens `GET /auth/<agent>/terminal?method=<id>`, which runs the agent's own command with that method's `args` and `env` as `agent-<name>` (`internal/guest/acp/signin.go`), and when it exits 0 `loftd` drops its connection to the agent, reconnects, and proves the credential with one discarded `session/new` before it sends every tab `authenticated` with `ok` from that probe and a fresh `agents` frame. An exit other than 0 reports `ok: false` without a probe, and a failed probe reports `ok: false` and keeps `needsSignIn` set. Both capabilities are pinned by `TestInitializeCapabilitiesAndLazyStatus` (`internal/guest/acp/acp_test.go:439-481`).

Capabilities the spec defines and we do not send: `plan`, `session.notices`, `session.compaction`, `subagents`, `session.configOptions.boolean`. The spec says an omitted capability means unsupported, so a conforming agent must not send `plan_update`, `plan_removed`, `notice`, compaction updates, subagent updates, or `type: "boolean"` config options to `loftd`. `ClientCapabilities` (`internal/guest/acp/protocol.go:44`) has no field for any of them, so they could not be advertised without a code change.

`session/new` passes exactly one MCP server, stdio, the desktop (`cmd/loftd/main.go:139-149`). The command is `loftd` itself, from `-self` or `os.Executable()` (`cmd/loftd/main.go:91,116-122`), and the gate port is `addr.CuaGatePort` (`internal/shared/addr/addr.go:23`):

```json
{
  "name": "computer",
  "command": "/path/to/loftd",
  "args": ["computer-mcp", "-gate", "http://127.0.0.1:8001"],
  "env": []
}
```

So every agent gets `computer_*` tools behind the same gate, takeover lock and action log as the browser's desktop (`guest.md`, Cua gate). No other MCP server is passed, and none comes from the browser. `cwd` is the workspace root. There is no `/acp/ws` message that reads a file, runs a command or talks to an agent: those are `/files/`, `/terminal/ws` and the ACP connection.

## The `/acp/ws` envelope

One JSON object per text frame. Non-JSON gets `{"type":"error","message":"invalid json"}` (`ws.go:195`); an unknown `type` gets `{"type":"error","message":"unknown message type"}` (`ws.go:335`). Every field below is in `wsClientMsg` (`ws.go:14-28`) or `wsServerMsg` (`ws.go:64-86`); all are optional except `type`, and `sessionId` is accepted as an alias for `id` wherever an `id` is used (`targetID`, `ws.go:30-35`).

### Browser → `loftd`

| `type` | Other fields | Effect | Answer |
|---|---|---|---|
| `sessions.list` | — | every stored session, newest first | `sessions`, or `error` |
| `session.new` | `agent`, `title` | create a session on that agent (default agent if `agent` empty) and attach this socket to it | `session`, or `error` |
| `session.attach` | `id`/`sessionId` | attach this socket to an existing session and replay its log | `session`, then replayed `update`s, then pending `permission`s, or `error` with `id` |
| `prompt` | `id`, `content`, legacy `prompt` | start a turn | nothing directly; `update`/`turn` follow, or `error` with `id` |
| `cancel` | `id` | ask the agent to stop the turn | nothing on success; `error` with `id` otherwise |
| `permission` | `id`, `requestId`, `optionId` or `outcome` | answer one permission request | nothing on success; `error` with `id` otherwise |
| `config` | `id`, `configId`, `value` | set one session config option | nothing directly; an `update` with `config_option_update` follows, or `error` with `id` |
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
{ "type": "authenticate", "agent": "claude", "methodId": "claude-login" }
```

`content` accepts three shapes in this order (`parsePromptBlocks`, `ws.go:37-62`): a JSON array of ACP `ContentBlock`s, a JSON string (wrapped as one `{ "type": "text", "text": ... }` block), or, when `content` is absent, the legacy `prompt` array. Anything else is `{"type":"error","id":...,"message":"invalid prompt content"}`. An empty result is rejected by the manager with `empty prompt` (`manager.go:385-387`). The browser should send the array form; the other two exist for the harness and older clients.

`permission` is forgiving on purpose (`ws.go:293-303`): `optionId` alone becomes `{ "outcome": "selected", "optionId": ... }`; an `outcome` object is used as given; neither becomes `{ "outcome": "cancelled" }`, so a bare `{ "type": "permission", "requestId": ... }` denies. `optionId` values are whatever the agent advertised — `loft-agent` sends `allow_once`, `allow_always`, `reject_once`, `reject_always` (`agent/src/acp.ts:234-238`), and other agents send their own.

`config` carries `value` as a string only (`ws.go:26-27`, `protocol.go:132-136`), so a boolean config option cannot be set from the browser today. When `configId` is `mode` and the session has modes but no config options, `loftd` calls the older `session/set_mode` and synthesises a `current_mode_update` (`manager.go:547-574`).

### `loftd` → browser

| `type` | Fields | When | Solicited? |
|---|---|---|---|
| `agents` | `defaultAgent`, `agents[]` | first frame after the socket opens (`ws.go:153-157`), after `authenticate` (`ws.go:328-332`), and after every `vault.*` message (`vault.go`) | unsolicited |
| `sessions` | `sessions[]` | answer to `sessions.list` (`ws.go:214`) | yes |
| `session` | `id`, `session`, `configOptions`, `modes`, `models`, `busy` | answer to `session.new` (`ws.go:233-241`) and `session.attach` (`ws.go:250-258`) | yes |
| `update` | `id`, `update` | a live `session/update` (`manager.go:807-811`), or a replayed one after `session` on attach (`ws.go:260-265`) | both |
| `permission` | `id`, `requestId`, `toolCall`, `options[]` | the agent asked for permission (`manager.go:843-849`), or one is still pending on attach (`ws.go:267-273`) | both |
| `turn` | `id`, `status`, `stopReason`, `error`, `busy` | turn started (`manager.go:432-438`), finished or cancelled (`manager.go:479-486`), failed (`manager.go:463-469`) | unsolicited |
| `error` | `id`, `agent`, `message` | a client message was rejected; `id` echoes the target when there was one, `agent` is set for `authenticate` (`ws.go:315`) | yes |
| `authenticated` | `agent`, `methodId`, `ok` | `authenticate` finished and its `session/new` probe succeeded, or a sign-in terminal exited 0 and its probe succeeded; `ok: false` for a non-zero exit or a failed probe, with `needsSignIn` kept and `authMethods` still in the frame. Sent to every tab, followed by `agents` (`signin.go`) | unsolicited |
| `elicitation` | `agent`, `requestId`, `message`, `url` | an agent on `user` sign-in sent `elicitation/create` in URL mode with an `https` URL on its `signInHosts`; sent to every tab, and to a tab that opens while it is unanswered | unsolicited |
| `elicitation.done` | `agent`, `requestId` | the agent sent `elicitation/complete`, the answer wasn't `accept`, or the agent connection closed | unsolicited |
| `vault` | `agent`, `ok`, `code`, `message` | a `vault.*` message finished; `code` is `wrong-key`, `exists` or `absent` when the helper said so (`vault.go`) | yes on failure, to every tab on success |

Every `vault.*` message ends in two frames: the `vault` reply and a fresh `agents` frame. Only the tab that asked gets the `vault` reply on failure; a success goes to every tab. The `agents` frame follows either way and goes to every tab, because the vault is guest-wide state that every tab has to act on: a tab that loses a create race is told `exists` with no state of its own to fall back on, and a tab that is merely watching has to learn that the vault is now open. The workspace UI therefore drives the vault from `agents` (`web/workspace/src/state/workspace.ts`), not from the outcome of its own request.

```json
{ "type": "agents", "defaultAgent": "loft", "agents": [
  { "name": "loft", "label": "Loft", "signIn": "gateway", "ready": true, "connected": true, "default": true,
    "authMethods": [{ "id": "loft-login", "name": "Sign in" }] }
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
{ "type": "authenticated", "agent": "claude", "methodId": "claude-login", "ok": true }
```

Field shapes come from `AgentStatus` (`manager.go:33-41`), `SessionSummary` (`manager.go:43-50`), `SessionMeta` (`internal/guest/acp/store.go:21-28`), `PermissionPrompt` (`manager.go:62-67`). `SessionMeta.agentSessionId` is the agent's own session id; it is not a credential and the browser has no use for it except debugging. `configOptions`, `modes` and `models` are the agent's `session/new` result passed through as raw JSON — `models` is our own extension, no ACP method defines it (`protocol.go:99-104`). Each option of a `select` is `{value, name, description?}`: the picker labels the choice with `name`, keeps `description` as its second line, and sends `value` back (`selectChoices` in `web/workspace/src/views/conversation.tsx`, `ChoiceSelect` in `web/shared/src/ui/select.tsx`). `loft-agent` puts the gateway model id in `value` and the admin's display name in `name` (`agent/src/acp.ts`), so the picker is a choice between names and the id only appears when no name is set; an agent that advertises its own models keeps its own names, which `loftd` passes through untouched. `ready` is a socket `stat`, `connected` is "a connection has been established and not closed" (`manager.go:202-227`); `authMethods` stays empty until the first connection to that agent. `needsSignIn` is set on an agent on `user` sign-in when `session/new` or `session/prompt` fails with ACP's auth-required error (`-32000`), cleared by the next success, a successful `authenticate` or a sign-in terminal exiting 0, and every change is broadcast as a fresh `agents` frame.

`update` is an ACP `SessionUpdate` object, unchanged, so the union is `@agentclientprotocol/sdk`'s: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `plan_removed`, `available_commands_update`, `current_mode_update`, `config_option_update`, `usage_update`, and the variants loftd will never deliver because it advertises no capability for them.

## Session lifecycle

**Create.** `session.new` calls `session/new` on the agent with `cwd` and the computer MCP server (`manager.go:265-268`), generates our own 12-byte hex id, writes the log header with the agent's `configOptions`/`modes`/`models`, registers a live session, subscribes the socket (`manager.go:275-310`, `ws.go:223-230`), and sends one `session`. The `title` in the request is ours: ACP `session/new` has no title field, so it goes to the log and into `sessions`, never to the agent. If the title is empty, the first text block of the first prompt becomes it, whitespace-collapsed and cut at 60 runes (`manager.go:402-407`, `manager.go:971-990`), recorded as a `meta` log line (`store.go:96-98`). A new session does **not** push a `sessions` frame; the browser learns the id from the `session` reply.

**Attach.** `session.attach` reads `/var/lib/loft/sessions/<id>.jsonl` (`store.go:131-209`), rebinds the subscriber, and returns the snapshot (`manager.go:312-363`). The frames arrive in exactly this order (`ws.go:243-274`):

1. `session` — meta, `configOptions`, `modes`, `models`, `busy` taken from the live session, not the log;
2. one `update` per logged update, in log order — this includes the `user_message_chunk`s that `loftd` itself wrote at prompt start;
3. one `permission` per permission request still unanswered for that session;
4. then live frames.

Attach never calls the agent's `session/load`; `TestWSLifecycleBusyReplayAndOnInput` asserts the log replay does not dial it (`acp_test.go:588-590`). `session/load` is used lazily, only when a prompt or config change needs the session on a fresh agent connection (`manager.go:660-713`), and the notifications it replays are dropped while that load is in flight so they cannot duplicate the log (`manager.go:801`).

The browser clears the view on the `session` frame that starts a replay (`web/workspace/src/state/workspace.ts:387-393`), which is what makes `session.attach` safe to repeat on every reconnect. It tells a create from an attach by matching the reply's agent against its own pending `session.new`, and only an attach clears the timeline, plan and usage (`web/workspace/src/state/workspace.ts:382-393`).

Two server-side ordering facts worth knowing. The replay batch is enqueued after `AttachSession` releases the manager lock, so an update that lands in that window can be queued *before* the `session` frame and is not part of the replay. And the attachment is per socket: a second tab replays the same log and receives the same live frames, with the same ids.

**Prompt.** `prompt` rejects an empty prompt, an invalid `content` shape, and a busy session — the last with `{"type":"error","id":...,"message":"session is busy"}` (`manager.go:395-398`). Otherwise, in this order:

1. the turn is marked busy and the title is derived if it was empty;
2. one `update` per prompt block, `sessionUpdate: "user_message_chunk"`, written to the log and broadcast (`manager.go:409-431`) — the browser must not echo its own prompt locally;
3. `{"type":"turn","status":"started","busy":true}` (`manager.go:432-438`) — no `stopReason`;
4. the agent's `session/update`s, each logged and broadcast as `update`;
5. `session/request_permission`s, each broadcast as `permission` and left pending until answered;
6. one `turn` with `busy:false` (`manager.go:445-488`).

| `turn.status` | `stopReason` | `error` | Meaning |
|---|---|---|---|
| `started` | — | — | turn running, `busy: true` |
| `finished` | the agent's `end_turn`, `max_tokens`, `max_turn_requests` or `refusal` | — | turn over normally |
| `cancelled` | `cancelled` | — | the agent honoured `session/cancel` |
| `error` | — | the failure text | `session/prompt` returned a JSON-RPC error, the connection was gone, or `session/load` failed first |

`loft-agent` returns `end_turn`, `cancelled`, `max_tokens` (the model hit its output limit) and `max_turn_requests` (`LOFT_MAX_STEPS`); a cancel ends the turn as `cancelled` whether it lands during the model stream, between chunks, or while a tool runs (`agent/src/acp.ts:326-338`). A failure is a JSON-RPC `-32603` whose **message** carries the text, so `turn.error` reads `acp rpc -32603: Internal error: 429: …`: `loftd` formats an ACP error from its code and message and drops `data` (`internal/guest/acp/protocol.go:16-18`), and the detail is load-bearing, because the UI's limit copy matches `429`, `rate limit` and `quota` in that text (`web/workspace/src/state/workspace.ts:323-330`). `session/load` replays each stored tool call at its final status, so a turn cancelled while the model was still emitting a tool call comes back `failed` rather than `in_progress` with no terminal update (`agent/src/acp.ts:85,126`).

**Queueing** is the browser's job and does not exist in `loftd`. The server's only defence is the busy check above, so a second `prompt` while a turn runs is an error, not a queue. The app queues in the view and dispatches on the next `turn` (`web/workspace/src/state/workspace.ts:424-463`, `web/workspace/src/state/workspace.ts:520-532`).

**Cancel.** `cancel` sends the ACP `session/cancel` notification and, before that, resolves every pending permission of that session to `cancelled` locally (`manager.go:490-518`). It answers nothing to the browser: the turn ends when the agent replies, which is why a cancel produces a `turn` with `status: "cancelled"` only after the agent has caught up, and never if the agent hangs. A second `cancel` is harmless. Cancelling does not unqueue anything, because the server holds no queue.

**Busy.** `busy` is "a `session/prompt` call is in flight" (`manager.go:211-220`). It is true from step 1 to step 6, and is carried on `session` and every `turn` frame. It is also `SessionSummary.busy` and `/status`'s `busy` (`internal/guest/loftd/server.go:118-126`). There is no standalone `busy` message; `OnBusy` exists in the manager but is not wired in the daemon (`cmd/loftd/main.go:139-153`). A closed agent connection fails the pending call, so the turn ends as `error` and `busy` goes false; a hung agent leaves `busy` true forever and, because the guest's idle stop requires `busy=false`, keeps the VM alive (`agents.md`). Not every message counts as user input for the idle clock: `session.new`, `prompt`, `cancel`, `permission`, `config` and `authenticate` do; `sessions.list` and `session.attach` do not (`ws.go:217,277,288,294,306,312`).

**Teardown.** `Manager.Close()` (`manager.go:174`) refuses new turns and waits for the running ones, so a caller can remove the session directory the moment it returns. Under the manager lock it sets the closed flag, which makes `StartPrompt` answer `acp manager closed` (`manager.go:425-428`); it then waits for every in-flight turn goroutine (`manager.go:434`, `manager.go:480`), and closes each agent connection and waits for its read loop (`conn.go:94`, `conn.go:197`), the goroutine that writes `session/update` lines. Once it returns, nothing the manager started can still write a session log. The wait is not a cancel: an in-flight `session/prompt` still ends with its own `turn` frame, and the context the manager was created with is what ends it early. `newTestManager` calls it in `t.Cleanup`, before `t.TempDir`'s removal runs (`acp_test.go:362`). Without it, `TestWSAcceptsAPromptLargerThan32KiB` failed every few hundred runs with `TempDir RemoveAll cleanup: unlinkat .../sessions: directory not empty`: the prompt goroutine's turn append recreated the log between `RemoveAll`'s unlink of the file and its rmdir of the directory. `TestCloseWaitsForThePromptTurn` holds the guarantee (`teardown_test.go:16`).

## Conformance gaps

One row per mismatch or missing feature. The web column cites `web/workspace/src/state/workspace.ts` and `web/shared/src/api/protocol.ts`, which `loftdev lint` typechecks and `loftdev check` tests along with the rest of `web/workspace` (`cmd/loftdev/lint.go:28-45`, `cmd/loftdev/check.go:49-53`).

| Topic | ACP spec says | `loftd` does | Web client does today | Action |
|---|---|---|---|---|
| `session/new` title | `session/new` takes `cwd`, `mcpServers` and optional `additionalDirectories`/`systemPrompt`; there is no title. Titles belong to `session/list`'s `SessionInfo` and to the `session_info_update` update (session-setup, prompt-turn) | accepts `title` on our own `session.new` (`ws.go:216-241`) and stores it in the log header (`store.go:69-90`), passing nothing to the agent (`manager.go:253-287`); derives one from the first prompt when empty (`manager.go:402-407`); never sends `session_info_update` | derives one from the first prompt (`workspace.ts:156-161`) and sends it with `session.new` (`workspace.ts:551-558`); shows whatever the `session` frame carries, falling back to `New task` when the title is empty (`workspace.ts:365-398`) | keep the title client-side; add `session_info_update` handling only when an agent starts sending titles, since `loft-agent` never does (`agent/src/store.ts:75` names every session "New session") |
| `session/new` result fields | `NewSessionResponse` is `sessionId` plus optional `configOptions` and `modes`; `models` is not ACP (schema, session-config-options, session-modes) | keeps `models` as an extension (`protocol.go:99-104`) and forwards all three on `session` (`ws.go:233-241`) | types the whole envelope (`protocol.ts:51-80`) and seeds the config controls from `session.configOptions` (`workspace.ts:394`), but leaves `modes` and `models` as `unknown` and unused (`protocol.ts:59-60`) | type `modes` if an agent uses the legacy mode API; `models` is ours to define or drop |
| `session/load` vs log replay | with `loadSession`, the client calls `session/load` and the agent replays history as `session/update`s before the response (session-setup) | replays its own JSONL on `session.attach` and calls `session/load` only when a prompt or config needs the session on a fresh agent connection (`manager.go:312-363`, `manager.go:660-713`); the notifications replayed during that load are dropped, not forwarded (`manager.go:801`) | reattaches for history and never expects a load (`workspace.ts:536-544`) | none for the browser; treat `session.attach` as the only history source |
| turn status vs stop reason | a turn ends with one `session/prompt` response carrying a `StopReason`; there is no start notification and no status vocabulary | adds `turn` frames with `status` `started`/`finished`/`cancelled`/`error` plus `stopReason` or `error` (`manager.go:432-438,463-469,479-486`) | branches on `status`: `started` sets running and busy only; `finished` ends the turn and releases one queued prompt; `cancelled` ends it with a `stopped` item and keeps the queue; `error` ends it and appends `turn.error` as an error item (`workspace.ts:424-463`). A `turn` for a session with no open view moves only that session's summary (`workspace.ts:425,435,443`) | keep it; this is a `loftd` extension the UI must not confuse with ACP's stop reason |
| `authenticated` and `agents` shape | `initialize` returns `authMethods`; `authenticate` is a request with `methodId`; terminal auth is a launch-and-reconnect flow (initialization, authentication) | `AgentStatus` is `name`, `label`, `signIn`, `ready`, `connected`, `default`, `authMethods` (`manager.go:33-41`); `agents` on open and after authenticate (`ws.go:153,328`); `authenticated` is `agent`, `methodId`, `ok` (`ws.go:322-326`); `authenticate` is refused unless `signIn == "user"` (`manager.go:614-616`); `authMethods` is empty until the first connection (`manager.go:202-227`) | decodes `defaultAgent` into `default` and keeps `signIn`, `ready`, `connected` and `authMethods` (`protocol.ts:11-19`, `workspace.ts:340-345`); marks the named agent connected on `authenticated` (`workspace.ts:464-466`); `SignInCard` (`web/workspace/src/views/sign-in.tsx`) shows when the active agent is on `user` sign-in and `needsSignIn`; it sends `authenticate` for agent methods, opens `/auth/<agent>/terminal` for terminal methods, shows `elicitation` links, and restarts a task that was waiting for sign-in | nothing to do for gateway agents |
| busy signalling | no such concept; the client knows because it is waiting on its own `session/prompt` | busy on `session` and `turn` (`ws.go:64-86`), on `SessionSummary` (`manager.go:43-50`), and in `/status` (`server.go:118-126`); no global push, `OnBusy` is unwired (`cmd/loftd/main.go:139-153`) | takes initial busy from `session` (`workspace.ts:373`) and keeps `SessionSummary.busy` in step with `turn.status` (`workspace.ts:424-443`, helper `workspace.ts:163-167`), so the indicator survives a reconnect | do not wait for a `busy` message; there is none |
| permission outcome shapes | the client answers `{outcome:{outcome:"selected",optionId}}` or `{outcome:{outcome:"cancelled"}}`, and MUST answer every pending request with `cancelled` when it cancels the turn (tool-calls, prompt-turn) | accepts `optionId` or `outcome` and defaults to `cancelled` (`ws.go:293-303`); the first answer wins and a second gets `unknown permission request` (`manager.go:520-535`); the answer is not broadcast, so other tabs keep their card | sends `optionId` only (`workspace.ts:511-518`); sends nothing when the user cancels (`workspace.ts:586-588`); closes cards from the tool call's status (`workspace.ts:251-258`) | answer with `outcome`; on cancel, answer every open permission with `cancelled`; close cards from the `turn` frame and expect no "resolved" message |
| config option narrow forms | `configOptions` entries have `id`, `name`, `type`, `currentValue` and flat or grouped `options`; `boolean` only when the client advertises it; `set_config_option` takes a string or boolean value and returns the complete list; the agent may push `config_option_update` (session-config-options) | `value` is a string on both hops (`ws.go:26-27`, `protocol.go:132-136`), so boolean options cannot be set; advertises no `boolean` capability (`manager.go:769-773`); answers a set with an `update` carrying `config_option_update` (`manager.go:585-601`); falls back to `session/set_mode` for `configId: "mode"` (`manager.go:547-574`) | seeds from `session.configOptions` and follows `config_option_update` (`workspace.ts:394`, `workspace.ts:233-235`); sends one string value and moves a `select` optimistically (`workspace.ts:613-619`); no handling for `boolean` options or grouped selects | `loftd` needs a typed value before any boolean option can exist; hide option types the UI does not know, as the spec asks |
| usage and cost | `usage_update` with `used`, `size` and optional `cost{amount,currency}`, cumulative for the session (prompt-turn) | passes the agent's update through untouched (`manager.go:788-812`); synthesises nothing | keeps only the latest update per view (`workspace.ts:239-245`), correct because the values are cumulative | none; render `cost` only when present |
| `plan_removed` | `plan` and `plan_removed` require the client's `plan` capability; without it the agent MUST use `plan`; `plan_removed` names a `planId` (agent-plan) | advertises no `plan` capability (`manager.go:767-775`, `protocol.go:44-48`), so a conforming agent sends neither; `loft-agent` sends no plan update at all | handles `plan` by replacing the checklist and `plan_removed` by clearing it (`workspace.ts:227-232`) | dead handling until something produces plans; if plans arrive later, advertise the capability and use `plan_update` with `planId` |
| available commands scope | `available_commands_update` lists the slash commands of one session, sent after the session exists and again when they change (slash-commands) | forwards it unchanged, with no per-session or per-agent filtering | stores it per agent and per view (`workspace.ts:399-407`, `workspace.ts:236-238`), a scope ACP does not define | key commands by session; `loft-agent` sends none, so the feature has no producer yet |
| cancelling an in-flight permission | on `session/cancel` the client MUST answer pending permissions with `cancelled`, and the agent MUST then return `stopReason: cancelled` (prompt-turn) | resolves its own pending permissions to `cancelled` before notifying the agent (`manager.go:502-515`), and drops them when an agent connection closes (`manager.go:881-886`); tells the browser nothing | leaves the card open and closes it only when the turn ends (`workspace.ts:251-258`, `workspace.ts:424-463`) | answer `cancelled` and close the card from the turn frame; do not rely on a message that says the request is gone |
| reconnect and attach | one JSON-RPC connection; a new connection starts with `initialize`, and `session/load` replays history (transports, session-setup) | a new socket is a bare subscriber: `agents` first (`ws.go:153`), nothing resumed; live state and pending permissions survive in the manager, the log is the history | reconnects with backoff and replays an outbox of unsent client messages on open (`acp-socket.ts:35,85,149`); when a live socket follows a reconnect it sends `sessions.list` and, if a session is active, `session.attach` (`workspace.ts:494-501`); a `session` reply that is not the session just created wipes that view's timeline, plan and usage before the replay lands (`workspace.ts:387-393`), so reattaching no longer duplicates the log | the duplicate-timeline defect is fixed by the clear-before-replay, so keep it. Still open: the outbox re-sends anything queued while the socket was down, including a `prompt`, which starts a turn the UI never rendered — keep prompts out of the outbox or drop them on reconnect |
| error surface | JSON-RPC error objects with codes `-32700`, `-32600`, `-32601`, `-32602`, `-32603`, `-32800`, `-32000`, `-32002` (error) | `/acp/ws` errors are a plain `{"type":"error","message":...}` with no code (`ws.go:195,220,335`); codes exist only inside the agent connection (`protocol.go:10-18`, `conn.go:237-273`), and a failed prompt is flattened into `turn.error` | shows `message` verbatim in the timeline of an open session (`workspace.ts:468-478`) | keep rendering `message`; do not parse codes |

## What the client must send first

`loftd` pushes `agents` as the first frame (`ws.go:153`), so the agent list and `defaultAgent` are the first thing to render. Nothing has to be sent before it: the client may send `sessions.list` immediately, and `connectAcpSocket` queues it until the socket is open (`acp-socket.ts:85,149`).

1. `{"type":"sessions.list"}` — the `sessions` reply is the only source of the session list at startup, and it carries `busy` per session.
2. `{"type":"session.attach","id":<active id>}` for the session on screen (or `{"type":"session.new","agent":<name>,"title":...}` to create one). The `session` reply is where `configOptions`, `modes` and the initial `busy` come from; only after it will `update`s and pending `permission`s arrive. There is no `sessions` push after `session.new`, so use the reply's id.
3. `{"type":"prompt","id":<id>,"content":[{...}]}` only while the view is not running, and only for the attached session if the view must see the turn; a second prompt is rejected with `session is busy`, so the client holds it in its own queue (`web/workspace/src/state/workspace.ts:520-532`). Do not add the user message locally: the first frames back are `user_message_chunk`s and then `turn started`.
4. To stop: `{"type":"cancel","id":<id>}`, and answer every open permission with `{"type":"permission","id":<id>,"requestId":<rid>,"outcome":{"outcome":"cancelled"}}`. Expect the end of the turn as a `turn` frame, not as a reply to `cancel`.
5. After a reconnect the socket is a stranger to `loftd`: send `sessions.list`, then `session.attach` for the active id. The `session` reply clears that view before the logged updates replay, and its `busy` says whether a turn survived the gap. Nothing replays by itself, and anything queued while the socket was down is re-sent on open (`acp-socket.ts:85,149`), so keep prompts out of that outbox.

## Traps

- **An agent line is capped at 16 MiB, and the cap is enforced while reading.** `MaxLineBytes` (`conn.go:20`) is read through `readLine` (`conn.go:228-263`), which accumulates into a buffer whose capacity never exceeds `MaxLineBytes+1` and refuses at the chunk that would cross it, so an oversized line is never in memory whole.
- **The read used to be unbounded.** `bufio.Reader.ReadBytes('\n')` buffered a whole line before the JSON decoder saw it: one 20 MiB `session/update` cost the guest 83960480 bytes of allocation, and a `computer_screenshot` result carrying a multi-megabyte base64 PNG is a realistic producer.
- **Over the limit is a disconnect, not a hang.** The connection fails the way a read error does (`conn.go:196-226`): in-flight calls get `acp agent "loft": message too large (limit 16777216 bytes)`, one `acp message over limit` warning goes to the journal with the agent and the limit, and `onClose` runs, so the UI sees the agent disconnect instead of a turn waiting on a line the guest is still reading. A line at the limit and a 15 MiB line are delivered intact, an 8 MiB base64 screenshot fits, and `TestAgentLineOverTheLimitClosesTheConnection` and `TestAgentLinesUpToTheLimitAreDelivered` hold both sides. The 16 MiB is `loftd`'s number, not ACP's: an agent that legitimately needs a longer line needs a larger cap here.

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
