# Codex app-server

Loftbox's native Codex adapter follows the MIT-licensed [T3 Code app-server client, provider probe and orchestration adapter](https://github.com/pingdotgg/t3code/tree/163c174803fdd44e17cd3cbc3d529d94ce28906a). The boundary is the published [Codex app-server protocol](https://developers.openai.com/codex/app-server/), not Codex's terminal UI or its credential files. The pinned CLI generates the wire schema used to check this integration. Unlike T3 Code, Loftbox already has an ACP client, tenant policy, encrypted agent homes and a persistent UI timeline. Keep those boundaries rather than introducing another orchestration server or credential broker.

| T3 Code pattern | Loftbox implementation |
|---|---|
| Scoped, initialized JSON-RPC transport | One stdio app-server per ACP connection, bounded control requests, independent server-request handlers, ordered notification projection and teardown on process exit. |
| Native thread and turn identity | ACP session IDs are native Codex thread IDs. Start and resume use the workspace and configured MCP servers; list and read stay in that workspace. Turns finish on `turn/completed`, not the acknowledgement of `turn/start`. Cancellation interrupts the identified turn. |
| Native item lifecycle and live deltas | ACP message and thought chunks, tool calls and updates, approval requests, plans and context usage are projected from app-server events. Replay uses the native transcript, without prompting it. |
| Provider catalog and account discovery | Model choices come from the entitled Responses models on the gateway or Codex's own visible catalog on a personal account. Account and quota probes do not open a thread or run a prompt. |
| Connect, disconnect, plan and limits | Use the provider's built-in device authorization on the guest, with an open link, copyable code, progress and cancellation. Signed-in cards show provider-reported email, plan, allowance windows and reset times. Disconnect does not reset the vault or erase transcripts. |

The reference revision above was studied in these files:

- [App-server client](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/packages/effect-codex-app-server/src/client.ts): separates native requests, server requests, notifications, and process termination.
- [CodexAdapterV2](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts): native thread and turn identity, streaming item lifecycle, settings changes and paginated history.
- [CodexProvider](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/apps/server/src/provider/CodexProvider.ts) and [codexUsageLimits](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/apps/server/src/provider/codexUsageLimits.ts): account readiness, native-versus-custom routing, model capabilities and optional rate-limit windows.
- [CodexSetupSection](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/apps/web/src/components/settings/CodexSetupSection.tsx) and [UsageLimits](https://github.com/pingdotgg/t3code/blob/163c174803fdd44e17cd3cbc3d529d94ce28906a/apps/web/src/components/usage/UsageLimits.tsx): connect, disconnect, plan identity and provider usage as visible account state.

T3 Code's MIT-licensed implementation is copyright 2026 T3 Tools Inc. Loftbox implements these patterns using its own ACP SDK, Go session manager and Solid/UI SDK surfaces rather than embedding T3 Code's orchestration stack, managed OAuth credential transfer or pooled subscription routing.

## Feature gate

| Question | Decision |
|---|---|
| Real work | Users can start, resume and stop Codex work and understand which account pays for it, without a terminal. |
| Setup | Continue with ChatGPT offers one action; device authorization works across the browser/guest boundary. No new operator settings. |
| Generality | Native Codex capabilities stay in the adapter; account status and controls are an optional ACP extension available to other agents, not a Codex-specific host API. |
| Owner | Core owns ACP, the account controls and the guest vault. Codex owns all provider authentication, model execution and transcripts. |
| Rich interaction | A small Settings row with a connection action and allowance bars, not a new dashboard or an app. |
| Continuity | The same guest home stores the credential and threads across VM stops. The browser's existing vault key is the only key that opens that home. The account snapshot is shared with connected tabs and refreshed on reconnect and Settings entry. |
| Status and control | Show signed out, checking, connected and unavailable separately. Never infer a plan or usage from a live socket. Cancel authorization at the provider, explicitly disconnect an idle agent, and keep the existing task history. |

## Account boundary

Use `account/login/start` with `chatgptDeviceCode`, `account/login/completed`, `account/login/cancel`, `account/read`, `account/rateLimits/read` and `account/logout` on the native app-server. The user's browser authenticates on the verification URL. No OAuth access or refresh token, authorization callback payload, credential file or externally supplied account ID travels through Loftbox. The adapter retains only the current login attempt and the provider's display metadata. It never reads `auth.json`.

The optional ACP account extension is advertised in agent capabilities. Loftd only invokes account actions for a configured user-sign-in agent, with its vault open. An account probe can fail independently of the task list. Provider identity and quota are sent only on the workspace ACP WebSocket, not the guest health endpoint used by the host. Quota data is provider-reported and optional; a missing or unavailable window does not mean zero usage. Gateway agents do not read personal quota or offer personal account actions. The existing one-user-per-tenant policy remains: there is no account pool, cross-tenant credential transfer or automatic switching between accounts.

The Settings card identifies the provider account separately from the user's Loftbox identity. It offers native sign-out, a fresh usage check, and links to ChatGPT for plan management. Plan changes and charges happen at the provider, not in Loftbox.
