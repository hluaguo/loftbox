# Guest

`loftd` (`cmd/loftd`) has four subcommands: `setup` (runs once as root from `/etc/loft`), `serve` (the daemon), `computer-mcp` (the stdio MCP server agents get) and `pty` (the terminal bridge, started per connection by `loft-terminal@.service`). The behaviour is recorded in `PRODUCT.md` §7; the unit and user wiring is `nix/modules/guest/default.nix`.

## Units and users

| Unit | User | Role |
|---|---|---|
| `loft-setup` | root | reads `/etc/loft`, renders env files, writes `/etc/hosts`, creates workspace dirs |
| `loftd` | `loftd` | inbound listener, workspace UI, ACP client, files, desktop and terminal WebSockets, Cua gate |
| `loft-desktop` | `computer` | `Xvnc -nolisten tcp`, openbox, Chromium |
| `loft-computer-cua` | `computer` | `cua-computer-server` on `127.0.0.1:8000` |
| `loft-agent-<name>.socket` → `loft-agent-<name>@.service` | `agent-<name>` | one agent process per `loftd` connection |
| `loft-terminal.socket` → `loft-terminal@.service` | `loft` | `loftd pty` for `/terminal/ws` |

Shared state goes through group `loftws` (gid 910, setgid `2770`) on `/var/lib/loft/workspace`. `loftvnc` (911) gates the VNC socket. Agent users are `agent-<name>` with gids from 920.

## Surface

Every request needs `X-Loftbox-Tenant` and a constant-time match on `X-Loftbox-Key`; Caddy adds both from `/auth`, so another host process that reaches the hostfwd port gets nothing. Routes are in `internal/guest/loftd/server.go`; `/status`, `/acp/ws`, `/terminal/ws`, `/desktop/` and `/desktop/ws`, `/files/{path}` (GET, PUT, DELETE) and `/`.

File access runs through `internal/shared/confined`, which opens with `openat2` and `RESOLVE_BENEATH`, so symlinks cannot leave the workspace. Uploads land in a temporary name and are renamed into place, and `PUT` creates any missing parent directories inside the workspace one segment at a time; downloads are always `Content-Disposition: attachment`.

## Setup

`setup` reads `identity.json`, `gateway.env`, `loftd.key`, `models.json` and `agents.json` from the read-only config share and renders:

- `/run/loft/agents/<name>.env`, mode 0600 owned by `agent-<name>`, with the gateway URL and key, `LOFT_MODELS_FILE`, `LOFT_DEFAULT_MODEL`, `LOFT_WORKSPACE` and the per-identity `HTTP_PROXY`;
- `/run/loft/terminal.env`, mode 0600 owned by `loft`, the same shape for identity `terminal`;
- `/run/loft/models.json`, mode 0640 root:`loftws`;
- `/etc/hosts` (`gateway.internal` to the slot's host TAP address) and an Xauthority file for the desktop.

## Computer use

The gate in `internal/guest/loftd/gate.go` fronts Cua at `127.0.0.1:8001`. Each command is classified (`observe`, `input`, `exec`, `fs`), checked against `guest.computer.allow`, denied while a human holds desktop control, appended to `/var/lib/loft/actions.jsonl`, and only then forwarded to `127.0.0.1:8000`. Unknown commands are denied. `computer-mcp` exposes the same gate to agents as `computer_*` tools, so any ACP agent gets the desktop without knowing about Cua.

## Traps

- `RestrictSUIDSGID=` turns `openat2` into `ENOSYS`; `loftd` must not set it, and a Nix assertion enforces that.
- `PrivateTmp=` hides `/tmp/.X11-unix`, and Xvnc runs `-nolisten local`, so the four desktop units share `/tmp` (asserted).
- python-xlib ignores `FamilyWild` Xauthority entries, so setup also writes a `FamilyLocal` entry for the hostname.
- systemd `path = [...]` replaces `PATH`: tools an agent's shell needs belong in every agent and terminal unit, not only in `environment.systemPackages`.
- Agent and terminal sockets disable `DefaultDependencies`, or they cycle with `loft-setup` through `sockets.target` (asserted).
- `/status`'s `lastInput` folds ACP, terminal and VNC input from one shared `Control`; the portal's idle sweep is driven by it.
