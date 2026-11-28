# Web

The browser surface is one design system and three apps. The behaviour is recorded in `PRODUCT.md` §2.1 and §7.5, and the visual and interaction rules in [../design-rules/README.md](../design-rules/README.md).

## Apps

| App | State | Contents |
|---|---|---|
| `web/shared` | built | design-system primitives in `src/ui/`, theme tokens in `src/theme/theme.css`, API clients in `src/api/` (`acp-socket.ts`, `files.ts`, `status.ts`, `terminal.ts`, `sign-in.ts`, `desktop.ts`, `http.ts`), `stub.ts` for marking stubs |
| `web/workspace` | built | the workspace app: `src/live.ts` binds the real clients, `src/views/` is the interface, `src/stub/` holds only the connectors stub, and `test/fixtures/` holds the scripted channel and fake clients the tests render with |
| `web/portal` | built | the sign-in app: the same Vite, Vitest and Tailwind shape as `web/workspace`; `src/sign-in.tsx` is the provider list, the signed-out line and the mapped `?error=` sentences, and `src/wake.tsx` posts `/api/wake` and polls `/api/workspace` until it can leave for the workspace |
| `web/admin` | shell | the admin app: the same shape, with a placeholder `src/app.tsx` for the five admin pages; the shell and its first pages are being built |
| `web/desktop` | planned | the placeholder page at `internal/guest/loftd/viewer/` stands in |

`web/workspace` is built by the flake as `web-workspace` (`nix/packages/web-workspace.nix`), which typechecks and tests it; the Go derivation copies that output over `internal/guest/loftd/workspace` before compiling (`flake.nix:72-74` feeds `webDist` into `nix/packages/go.nix:42-48`), so a Nix-built `loftd` serves the app itself. `web/portal` and `web/admin` are built the same way as `web-portal` (`nix/packages/web-portal.nix`) and `web-admin` (`nix/packages/web-admin.nix`), and `loftbox`'s `webDist` copies them over `internal/host/portal/webdist/portal` and `internal/host/portal/webdist/admin` before compiling, so a Nix-built `loftbox` serves both shells. Each app builds its own `dist/` and Vite's default `base: "/"` puts the bundles at `/assets/`; the portal serves `/assets/` from whichever of its two apps holds the file (`internal/host/portal/server.go:600-614`), and the shells share every asset name whose content is identical. `internal/guest/loftd/spa.go` serves the workspace shell with `no-store` and a CSP, `/assets/` immutable, any other real file as itself, and the index for a GET that accepts HTML so an in-app route survives a reload (`spa.go:11-13`, `spa.go:25-66`); `internal/host/portal/server.go:586-598` serves each portal shell the same way, after the admin gate for `web/admin`. A plain `go build ./cmd/loftd` in a checkout still embeds the placeholder `internal/guest/loftd/workspace/index.html`, and a plain `go build ./cmd/loftbox` still embeds `internal/host/portal/webdist/{portal,admin}/index.html`.

`loftdev lint` runs `loftbox-vet`, oxlint over the tree, then typechecks `agent`, `web/portal`, `web/admin` and `web/workspace` (`cmd/loftdev/lint.go:17-27`, `cmd/loftdev/lint.go:37-45`); `loftdev check` runs the tests of the same packages (`cmd/loftdev/check.go:49-53`). Every app's tsconfig includes `../shared/src`, so `web/shared` is typechecked with each of them.

The data behind those screens is real: `web/workspace/src/live.ts` (`createLiveLoftd`) binds `connectAcpSocket(workspaceSocketUrl("/acp/ws"))`, `createStatusApi`, `createFilesApi`, `createTerminalApi`, `createSignInApi` and `createDesktopApi`, and `web/workspace/src/main.tsx` renders over it. Connectors are the only stubbed backend (`web/workspace/src/stub/connectors.ts`). The scripted session channel, the in-memory filesystem and the fake files, desktop, terminal and status clients are test fixtures under `web/workspace/test/fixtures/`, reached only from `test/`, so the built bundle carries product code and the connectors stub.

## `/acp/ws`

`loftd`'s bridge between the UI and the agent sessions (`internal/guest/acp/ws.go`, field by field in [acp.md](acp.md)). Client messages may use `sessionId` instead of `id`, and `prompt` takes a content-block array, a plain string, or the legacy `prompt` field.

| Direction | Messages |
|---|---|
| UI → `loftd` | `sessions.list`, `session.new {agent, title}`, `session.attach {id}`, `prompt {id, content}`, `cancel {id}`, `permission {id, requestId, optionId or outcome}`, `config {id, configId, value}`, `authenticate {agent, methodId}`, `elicitation {requestId, action}`, `vault.create`/`vault.unlock`/`vault.reset {agent, key}` |
| `loftd` → UI | `agents {defaultAgent, agents[]}`, `sessions`, `session {id, session, configOptions, modes, models, busy}`, `update {id, update}`, `permission {id, requestId, toolCall, options}`, `turn {id, status, stopReason, error, busy}`, `error {id, message}`, `authenticated {agent, methodId, ok}`, `elicitation {agent, requestId, message, url}`, `elicitation.done {agent, requestId}`, `vault {agent, ok, code}` |

`agents` is the first frame after the socket opens. `session` answers `session.new` and `session.attach`; on an attach it is followed by the replayed `update`s and then the still-pending `permission`s, and it clears the view first so the replay does not double a timeline that is already on screen. `turn.status` is `started`, `finished`, `cancelled` or `error`, and the `busy` flag on `session` and `turn` is the only in-band sign that a prompt is running: there is no separate `busy` message. `update` carries the ACP `session/update` payload unchanged, so the UI renders ACP's own content types (message and thought chunks, tool calls with diffs, plans, config options, usage) and every agent's work looks the same. Types come from `@agentclientprotocol/sdk`.

## Other endpoints the UI uses

Every request needs `X-Loftbox-Tenant` and `X-Loftbox-Key`; Caddy adds both from `/auth`, and `loftd` checks them before routing (`internal/guest/loftd/server.go:64-68`, `server.go:86-92`). The clients share `web/shared/src/api/http.ts`: same-origin credentials, `cache: "no-store"`, a 15 s timeout, and an `HttpError` that carries the server's `{"error": ...}` text (`web/shared/src/api/http.ts:14`, `http.ts:41-63`).

- `/status`: `{ready, busy, lastInput, agents[], desktop{running, control, lastInput}, cua{ok, error}, disk{usedBytes, totalBytes}}`, mapped onto `WorkspaceStatus` in `web/shared/src/api/status.ts:42-58` and polled every 15 s (`web/workspace/src/app.tsx:94-100`). The ready/working dot and the desktop-control flag come from here.
- `/files/{path}`: a directory GET returns `[{name, dir, size, mtime}]`, a file GET returns the file as an attachment, PUT returns 201 and DELETE 204. The files pane browses one directory at a time with `listDir` (`web/workspace/src/views/side-pane.tsx:159-191`); `list` still walks the whole tree breadth-first under a 400-entry and depth-5 cap, skipping a directory that fails to list (`web/shared/src/api/files.ts:81-97`), and subscribers re-read every 5 s and on window focus (`web/shared/src/api/files.ts:109-141`). Every path segment is percent-encoded and `.`/`..` are refused, so the client can address only paths inside the workspace (`web/shared/src/api/files.ts:21-33`).
- `/terminal/ws`: binary frames are pty bytes in both directions; a text frame is a JSON control message, `{"type":"resize","cols":n,"rows":n}` or `{"type":"input","data":"..."}`, and any other frame is written to the pty as input (`internal/guest/pty/ws.go:78-121`). `web/shared/src/api/terminal.ts` sends input as binary and resize as text, queues both until the socket opens, decodes output as a UTF-8 stream and resolves `ready` on open (`terminal.ts:27-92`); the pane resizes from a `ResizeObserver` (`web/workspace/src/views/side-pane.tsx:342-368`).
- `/auth/<agent>/terminal?method=<id>`: the same framing, for a sign-in terminal. `createSignInApi` opens it through `createTerminalApi`, and `SignInCard` (`web/workspace/src/views/sign-in.tsx`) shows the output with escape sequences removed and `https` URLs as links, because the CLI's login prints a URL and asks for a code to be pasted back.
- `/desktop/` is the viewer for the pane's iframe, and `?control=1` asks for control of it (`web/shared/src/api/desktop.ts:9-15`); the RFB socket at `/desktop/ws?control=1` takes the takeover lock (`internal/guest/loftd/vnc.go:199`). `web/desktop` does not exist yet, so the iframe still shows the placeholder viewer.

## Traps

- The workspace app's shell is `no-store` with a CSP of `default-src 'self'` plus inline styles, and only `/assets/` is cached for a year (`internal/guest/loftd/spa.go:11-13`); the portal and admin pages set the same CSP and asset caching in `internal/host/portal/server.go:594-609`. A new asset host or font needs that policy changed in both places.
- File downloads are always attachments; previews are rendered by the UI, not the server.
- The ACP socket is a plain WebSocket on the workspace origin, so the origin boundary (P8) is what keeps `/admin` away from tenant content.
- `web/shared` is the only place raw colours and Tailwind palette classes are allowed; `loftbox-guard/no-raw-colors` enforces it everywhere else.
