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

## Memory and disk

Every writable path in the guest except `/var/lib/loft` is RAM-backed, so the caps below are taken out of the guest's own `guest.memMiB` (6144 MiB by default):

| Path | Backing | Cap | Where it comes from |
|---|---|---|---|
| `/` | tmpfs | 50% of RAM (3072 MiB) | microvm.nix `mounts.nix`, `size=50%` |
| `/tmp` | tmpfs | 50% of RAM (3072 MiB) | `boot.tmp.tmpfsSize = "50%"`, the NixOS default |
| `/run` | tmpfs | 50% of RAM (3072 MiB) | systemd's own `/run` mount; nothing here sets a size |
| journal | `/run/log/journal` | 10% of `/run` (307 MiB) | journald's `RuntimeMaxUse` default; nothing here sets it |
| `/var/lib/loft` | ext4 on the tenant volume | `guest.stateMiB` (20480 MiB, sparse) | host module, portal |
| `/etc/loft` | 9p, read-only | n/a | host module |

The three RAM caps add up to 9216 MiB, half again what the guest has, so a writer that fills `/tmp` or `/run` reaches the kernel's OOM killer before it reaches `ENOSPC`, and what gets killed is whichever process the kernel scores highest, usually the agent. A percentage cap on a RAM-backed filesystem grows with the memory it competes for, which is why the table above bounds nothing useful.

The fix belongs in `nix/modules/guest/default.nix`, which this round's audit only proposes: fix `/tmp` at 1024 MiB with `boot.tmp.tmpfsSize`, fix the journal at 256 MiB with `services.journald.extraConfig = "RuntimeMaxUse=256M"`, and assert that `boot.tmp.tmpfsSize` carries no `%` and that the two caps together fit in half of `microvm.mem`. Bounding `/` and `/run` is harder: both mounts are created outside the module (microvm.nix uses `mkDefault` for the root tmpfs, and systemd mounts `/run` itself), and both need a `mount -o remount,size=` unit that only a boot can verify.

The journal is the guest's main log sink: every unit writes `StandardError=journal`, agents included, and with `services.logrotate.enable = false` and `storage = volatile` nothing else collects or rotates in the guest. 256 MiB would be about 1.3M lines.

`guest.stateMiB` holds the workspace, the browser profile, `/var/lib/loft/sessions/*.jsonl` and `/var/lib/loft/vault/<agent>.luks`. The vault is one file per agent on `user` sign-in, `ContainerSize = 256 << 20` sparse, formatted ext4 and mounted at `/run/loft/vault/<agent>`; its metadata costs a few MiB inside that 256, and the file's pages count as page cache rather than guest memory while it is mapped. Two agents on user sign-in therefore reserve 512 MiB of the tenant volume before any workspace data, and `stateMiB` itself is only checked to be at least 1024 MiB.

## Sockets and message sizes

Every guest socket is `Accept=yes`, so each connection it accepts is a process: `loft-agent-<name>@` and `loft-auth-<name>@` run an agent, `loft-terminal@` runs a shell, `loft-vault@` runs the vault helper. Only `loft-vault` sets `MaxConnections` (4). `loft-terminal.socket`, `loft-agent-<name>.socket` and `loft-auth-<name>.socket` have no bound, so a client with a workspace cookie can open connections until the guest runs out of memory, each one an agent or a shell; `Backlog` is left at systemd's default on all of them. Giving all four families `MaxConnections = 4` and asserting it for every socket in the module is the proposed change to that file.

| Path | Limit |
|---|---|
| `/acp/ws` | 1 MiB per WebSocket message (`maxWSMessage`), so one prompt can carry a large diff or log; the library's own default is 32 KiB and drops the connection instead |
| `/terminal/ws` | 1 MiB per message |
| `/desktop/ws` | the WebSocket read limit is off: `websocket.NetConn` sets it to -1, and the RFB parser bounds each message instead (16 MiB for a clipboard paste, 256 KiB for `SetEncodings`) |
| `/files/{path}` PUT | 1 GiB (`maxUpload`) |
| `/files/{path}` GET of a directory | no bound: one JSON array with every entry, and a `ReadDir` of a workspace with 100k files builds it in the guest's memory |

The `/acp/ws` limit is what a pasted prompt or an image block runs into. At 32 KiB a paste of a few pages of text closed the socket, which the workspace UI shows as a dropped connection; 1 MiB lets a prompt carry a large diff or a log and still bounds one connection's memory. Both numbers are now in `internal/guest/acp/ws.go` rather than in the library's default.

A subscriber's outgoing queue is capped at 2048 messages and 8 MiB (`maxQueuedMessages`, `maxQueuedBytes`). Past either the subscriber is closed and `/acp/ws` answers with `StatusTryAgainLater`, so a tab that stops reading (a suspended laptop, a stalled network) reconnects and re-attaches instead of growing the guest until it OOMs. Session replay of a 100 MB log still builds that whole log in memory when it is read, before the queue sees it; `SessionStore.Read` has no cap.

## Sessions

One JSONL file per session in `/var/lib/loft/sessions`, one line per update, appended as the turn runs. Nothing prunes them: the volume fills until the upload or the session write fails, and there is no retention and no cap on a single file. Attaching a session replays its whole file through `/acp/ws`, and `SessionStore.List`, which `sessions.list` calls, reads and decodes every file in full to recover each session's `Updated` timestamp, so opening the session list costs the total bytes of every session ever written, once per tab that asks. A bound on session count or size, and a cheaper listing (header plus last-line scan, or an index), are open work rather than shipped behaviour.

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

The gate is the only consumer Cua allows. `nix/modules/guest/default.nix` builds the port once (`cuaPort`), passes it to `cua-computer-server --host 127.0.0.1 --port <n>`, and puts `oif lo tcp dport <n> meta skuid != 901 drop` first in the guest's output chain — before `ct state established,related accept`, so an agent cannot ride a conntrack entry that loftd opened. A guest assertion fails the evaluation if that rule moves behind the conntrack shortcut, disappears, or the server stops listening on `127.0.0.1:<n>`; `loftdev check host` re-checks it from `agent-loft` (`verifyAgentLoopbackProbe`).

## Traps

- `RestrictSUIDSGID=` turns `openat2` into `ENOSYS`; `loftd` must not set it, and a Nix assertion enforces that.
- `PrivateTmp=` hides `/tmp/.X11-unix`, and Xvnc runs `-nolisten local`, so the four desktop units share `/tmp` (asserted).
- python-xlib ignores `FamilyWild` Xauthority entries, so setup also writes a `FamilyLocal` entry for the hostname.
- systemd `path = [...]` replaces `PATH`: tools an agent's shell needs belong in every agent and terminal unit, not only in `environment.systemPackages`.
- Agent and terminal sockets disable `DefaultDependencies`, or they cycle with `loft-setup` through `sockets.target` (asserted).
- `/status`'s `lastInput` folds ACP, terminal and VNC input from one shared `Control`; the portal's idle sweep is driven by it.
