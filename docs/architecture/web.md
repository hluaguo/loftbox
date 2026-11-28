# Web

The browser surface is one design system and, for now, one app. The behaviour is recorded in `PRODUCT.md` §2.1 and §7.5, and the visual and interaction rules in [../design-rules/README.md](../design-rules/README.md).

## Apps

| App | State | Contents |
|---|---|---|
| `web/shared` | built | design-system primitives in `src/ui/`, theme tokens in `src/theme/theme.css`, API clients in `src/api/` (including `acp-socket.ts`), `stub.ts` for marking stubs |
| `web/workspace` | prototype | the workspace UI, with every backend stubbed in `src/stub/` |
| `web/portal`, `web/admin`, `web/desktop` | planned | placeholder pages at `internal/host/portal/webdist/` and `internal/guest/loftd/{workspace,viewer}/` stand in |

No app is built by the flake yet, so the binaries embed the placeholder pages. `web/` is oxlinted but not typechecked or tested by `loftdev lint` or `loftdev check`; check the prototype with the commands in [../infra/tooling.md](../infra/tooling.md).

## `/acp/ws`

`loftd`'s bridge between the UI and the agent sessions (`internal/guest/acp/ws.go`).

| Direction | Messages |
|---|---|
| UI → `loftd` | `sessions.list`, `session.new {agent, title}`, `session.attach {id}`, `prompt {id, content}`, `cancel {id}`, `permission {id, requestId, optionId, outcome}`, `config {id, configId, value}`, `authenticate {agent, methodId}` |
| `loftd` → UI | `agents`, `sessions`, `session`, `update {id, update}`, `permission {id, requestId, toolCall, options}`, `turn {id, status, stopReason}`, `busy`, `error {id, message}`, `authenticated` |

`update` carries the ACP `session/update` payload unchanged, so the UI renders ACP's own content types (message and thought chunks, tool calls with diffs, plans, config options, usage) and every agent's work looks the same. Types come from `@agentclientprotocol/sdk`.

## Other endpoints the UI uses

`/status` (readiness, agents, desktop control, Cua health, disk), `/files/{path}` (GET as a JSON listing for directories or an attachment for files, PUT, DELETE), `/desktop/` with `/desktop/ws` (`?control=1` takes the desktop), and `/terminal/ws`. Every one of them requires `X-Loftbox-Tenant` and `X-Loftbox-Key`, which Caddy adds from `/auth`.

## Traps

- The embedded app is served with `Cache-Control: no-store` and a CSP of `default-src 'self'` plus inline styles; a new asset host needs that policy changed in `internal/host/portal/server.go`.
- File downloads are always attachments; previews are rendered by the UI, not the server.
- The ACP socket is a plain WebSocket on the workspace origin, so the origin boundary (P8) is what keeps `/admin` away from tenant content.
- `web/shared` is the only place raw colours and Tailwind palette classes are allowed; `loftbox-guard/no-raw-colors` enforces it everywhere else.
