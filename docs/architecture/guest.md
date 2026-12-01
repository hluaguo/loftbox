# Guest

`loftd` (`cmd/loftd`) has five subcommands: `setup` (runs once as root from `/etc/loft`), `serve` (the daemon), `computer-mcp` (the stdio MCP server agents get), `pty` (the terminal bridge, started per connection by `loft-terminal@.service` and `loft-auth-<name>@.service`) and `vault` (the root helper behind `loft-vault@.service`). The behaviour is recorded in `PRODUCT.md` §7; the unit and user wiring is `nix/modules/guest/default.nix`.

## Units and users

| Unit | User | Role |
|---|---|---|
| `loft-setup` | root | reads `/etc/loft`, renders env files, writes `/etc/hosts`, creates workspace dirs |
| `loftd` | `loftd` | inbound listener, workspace UI, ACP client, files, desktop and terminal WebSockets, Cua gate |
| `loft-computer.path` → `loft-computer.target` | root | starts the desktop units once `loftd` writes `/run/loft/computer-wake/request` |
| `loft-desktop` | `computer` (group `loftvnc`) | `Xvnc -nolisten tcp -nolisten local -UseBlacklist 0` on `/run/loft/desktop/vnc.sock`. The socket is 0660 and only `loftd` reaches it, and `-SecurityTypes None` gives the blacklist nothing to protect, so a client's repeated connections can never lock every viewer out (the failure that made Take control return 1008) |
| `loft-desktop-wm`, `loft-desktop-browser` | `computer` | openbox; Chromium with its profile under `/var/lib/loft/browser` |
| `loft-computer-cua` | `computer` | `cua-computer-server` on `127.0.0.1:8000` |
| `loft-agent-<name>.socket` → `loft-agent-<name>@.service` | `agent-<name>` | one agent process per `loftd` connection |
| `loft-auth-<name>.socket` → `loft-auth-<name>@.service` | `agent-<name>` | one sign-in terminal per connection, for `/auth/<name>/terminal` |
| `loft-terminal.socket` → `loft-terminal@.service` | `loft` | `loftd pty` for `/terminal/ws` |
| `loft-vault.socket` → `loft-vault@.service` | root | creates, opens and resets an agent's encrypted home ([byo-subscription.md](byo-subscription.md#the-vault)) |

Shared state goes through group `loftws` (gid 910, setgid `2770`) on `/var/lib/loft/workspace`. `loftvnc` (911) gates the VNC socket. Agent users are `agent-<name>` with gids from 920.

## Memory and disk

Every writable path in the guest except `/var/lib/loft` is RAM-backed, so the caps below are taken out of the guest's own `guest.memMiB` (6144 MiB by default):

| Path | Backing | Cap | Where it comes from |
|---|---|---|---|
| `/` | tmpfs | 50% of RAM (3072 MiB) | microvm.nix `mounts.nix`, `size=50%` |
| `/tmp` | tmpfs | 1024 MiB | `boot.tmp.tmpfsSize`, set by the guest module |
| `/run` | tmpfs | 50% of RAM (3072 MiB) | systemd's own `/run` mount; nothing here sets a size |
| journal | `/run/log/journal` | 256 MiB | `services.journald.extraConfig`, set by the guest module |
| `/var/lib/loft` | ext4 on the tenant volume | `guest.stateMiB` (20480 MiB, sparse) | host module, portal |
| `/etc/loft` | 9p, read-only | n/a | host module |

`/` and `/run` are still capped at a percentage, and those two are what the module cannot reach: microvm.nix sets the root tmpfs with `lib.mkDefault`, so overriding it means redefining the root mount options, and systemd mounts `/run` itself. A `mount -o remount,size=` unit would bound them, and only a boot can confirm it, so it is not here. What the module does pin is the rest: `/tmp` at 1024 MiB and the journal at 256 MiB, both asserted — `boot.tmp.tmpfsSize` may not contain `%`, and the two caps together must fit in half of `microvm.mem` (`(1024 + 256) * 2 <= mem`, so the dev VM's 3072 MiB passes and anything under 2560 MiB fails). A writer that fills `/` or `/run` still reaches the kernel's OOM killer before it reaches `ENOSPC`, and what gets killed is whichever process the kernel scores highest, usually the agent.

The journal is the guest's main log sink: every unit writes `StandardError=journal`, agents included, and with `services.logrotate.enable = false` and `storage = volatile` nothing else collects or rotates in the guest. 256 MiB is about 1.3M lines.

`guest.stateMiB` holds the workspace, the browser profile, `/var/lib/loft/sessions/*.jsonl` and `/var/lib/loft/vault/<agent>.luks`. The vault is one file per agent on `user` sign-in, `ContainerSize = 256 << 20` sparse, formatted ext4 and mounted at `/run/loft/vault/<agent>`; its metadata costs a few MiB inside that 256, and the file's pages count as page cache rather than guest memory while it is mapped. Two agents on user sign-in therefore reserve 512 MiB of the tenant volume before any workspace data, and `stateMiB` itself is only checked to be at least 1024 MiB.

## Sockets and message sizes

Every guest socket is `Accept=yes`, so each connection it accepts is a process: `loft-agent-<name>@` and `loft-auth-<name>@` run an agent, `loft-terminal@` runs a shell, `loft-vault@` runs the vault helper. All four families set `MaxConnections = maxSocketConnections` (4), and an assertion requires a positive `MaxConnections` on every socket the module declares, so a client with a workspace cookie cannot open connections until the guest runs out of memory. `Backlog` is left at systemd's default on all of them.

| Path | Limit |
|---|---|
| `/acp/ws` | 1 MiB per WebSocket message (`maxWSMessage`), so one prompt can carry a large diff or log; the library's own default is 32 KiB and drops the connection instead |
| `/terminal/ws` | 1 MiB per message |
| `/desktop/ws` | the WebSocket read limit is off: `websocket.NetConn` sets it to -1, and the RFB parser bounds each message instead (16 MiB for a clipboard paste, 256 KiB for `SetEncodings`) |
| `/files/{path}` PUT | 1 GiB (`maxUpload`) |
| `/files/{path}` GET of a directory | no bound: one JSON array with every entry, and a `ReadDir` of a workspace with 100k files builds it in the guest's memory |
| `/preview/{path}` GET or HEAD | 4 MiB for HTML and SVG, 32 MiB for supported raster images, PDFs and OOXML Office documents; larger files remain downloadable. Office preview parses at most 16 MiB per XML part and 32 MiB in total, with bounded paragraphs, rows and slides; no document code or external relationships are run. |

The `/acp/ws` limit is what a pasted prompt or an image block runs into. At 32 KiB a paste of a few pages of text closed the socket, which the workspace UI shows as a dropped connection; 1 MiB lets a prompt carry a large diff or a log and still bounds one connection's memory. The limit is `maxWSMessage` in `internal/guest/acp/ws.go`.

A subscriber's outgoing queue is capped at 2048 messages and 8 MiB (`maxQueuedMessages`, `maxQueuedBytes`). Past either the subscriber is closed and `/acp/ws` answers with `StatusTryAgainLater`, so a tab that stops reading (a suspended laptop, a stalled network) reconnects and re-attaches instead of growing the guest until it OOMs. Session replay of a 100 MB log still builds that whole log in memory when it is read, before the queue sees it; `SessionStore.Read` has no cap.

## Sessions

One JSONL file per session in `/var/lib/loft/sessions`, one line per update, appended as the turn runs. Nothing prunes them: the volume fills until the upload or the session write fails, and there is no retention and no cap on a single file. Attaching a session replays its whole file through `/acp/ws`, so a long session costs its own size in guest memory when a tab opens it.

`sessions.list`, which every tab asks for on load, goes through `SessionStore.List` and `Summary`: the header line plus the next three lines for the derived title, then the last 16 KiB of the file for the newest timestamp, with the file's mtime as a floor. The cost per session is therefore a constant (about 50 KiB measured, mostly the tail window and the decoded lines in it) instead of the size of the conversation. It was 1094.7 KiB per session at 1000 updates before, against 8.4-12.9 KiB with 4 updates; the same 20x1000 case now measures 49.9 KiB per session, and `TestSessionListCostDoesNotGrowWithUpdates` fails if it goes back over 64 KiB, or over four times that under `-race`, where the detector inflates the same allocations. `Updated` is the later of the newest line's timestamp and the file's mtime, so the list order survives a guest clock that disagrees with the filesystem.

The header is written to `<id>.jsonl.tmp` and renamed into place, so an interrupted create leaves no session under its final name. `List` skips a `.jsonl` whose header cannot be read rather than failing the whole list: one file the guest can no longer parse costs that session its place in the list, not every tab its session list. `Read` still refuses such a file, so attaching it reports why. `TestListSurvivesASessionFileWithoutAHeader` holds both.

A line that cannot be appended is not the turn's result, so the turn carries on: the update is still broadcast, the turn still ends with its stop reason, and the loss is one `session log write failed` warning at warn level carrying the session id, the operation (`title`, `prompt`, `update`, `mode`, `config` or `turn`), the error, and the clause that a partial last line would make the session unreplayable. Every append in the manager routes its error through `Manager.logWrite`; the header is the one line not covered, because `Create` returns its error to `session.new` and the caller reports it. `TestSessionLogWriteFailureWarnsAndTheTurnFinishes` deletes the sessions directory mid-session and holds both halves: three warnings (prompt, update, turn) and a `turn` frame that still finishes.

## Surface

Every request needs `X-Loftbox-Tenant` and a constant-time match on `X-Loftbox-Key`; Caddy adds both from `/auth`, so another host process that reaches the hostfwd port gets nothing. Routes are in `internal/guest/loftd/server.go`; `/status`, `/acp/ws`, `/_loftbox/control/sessions` (GET, plus POST `/backup` and `/{id}/cancel`, host-only with a derived control header), `/auth/{agent}/terminal`, `/terminal/ws`, `/desktop/`, `/desktop/ws`, `/desktop/wake` (POST), `/files/{path}` (GET, PUT, DELETE), `/preview/{path}` (GET, HEAD), `/routines` (GET, POST), `/routines/{id}` (PUT, PATCH, DELETE) and `/`.

File access runs through `internal/shared/confined`, which opens with `openat2` and `RESOLVE_BENEATH`, so symlinks cannot leave the workspace. Uploads land in unique, exclusively created temporary files and are renamed into place, and `PUT` creates any missing parent directories inside the workspace one segment at a time. `If-None-Match: *` uses an atomic no-replace rename and returns 412 on a collision. Downloads are always `Content-Disposition: attachment`; the separate preview route uses allowlisted inline content types, `nosniff` and a restrictive content security policy, including sandboxing for HTML and SVG.

Routines use `internal/guest/loftd/routines.go` and store a bounded list of definitions and acknowledgement history in `sessions/routines.json`, separate from ACP JSONL. Writes are serialized and replace the file after syncing the temporary file. No scheduler or agent dispatch runs inside the guest.

## Setup

`setup` reads `identity.json`, `gateway.env`, `loftd.key`, `models.json` and `agents.json` from the read-only config share and renders:

- `/run/loft/agents/<name>.env`, mode 0600 owned by `agent-<name>`, with the gateway URL and key, `LOFT_MODELS_FILE`, `LOFT_DEFAULT_MODEL`, `LOFT_WORKSPACE` and the per-identity `HTTP_PROXY`;
- `/run/loft/terminal.env`, mode 0600 owned by `loft`, the same shape for identity `terminal`;
- `/run/loft/models.json`, mode 0640 root:`loftws`, and `/run/loft/agents.json`, which tells `loftd` the agents this tenant may use;
- `/etc/hosts` (`gateway.internal` to the slot's host TAP address) and an Xauthority file for the desktop.

## Computer use

The gate in `internal/guest/loftd/gate.go` fronts Cua at `127.0.0.1:8001`. Each command is classified (`observe`, `input`, `exec`, `fs`), checked against `guest.computer.allow`, denied while a human holds desktop control, appended to `/var/lib/loft/actions.jsonl`, and only then forwarded to `127.0.0.1:8000`. The log is bounded by `loftd.ActionsLog`: past 8 MiB (`MaxActionsBytes`) the live file is renamed to `actions.jsonl.1` and a new one started, so the trail costs at most 16 MiB of the tenant volume. Append-only, the same 200000 commands measured 33.6 MiB. Unknown commands are denied. `computer-mcp` exposes the same gate to agents as `computer_*` tools, so any ACP agent gets the desktop without knowing about Cua.

The permitted agent command and an explicit human wake request share the `/run/loft/computer-wake/request` activation marker. An agent command additionally waits for Cua readiness; a human request returns once activation has been requested, and the viewer reconnects while the desktop starts. Watching the desktop and polling status do not request activation or hold the control lease.

The gate is the only consumer Cua allows. `nix/modules/guest/default.nix` builds the port once (`cuaPort`), passes it to `cua-computer-server --host 127.0.0.1 --port <n>`, and puts `oif lo tcp dport <n> meta skuid != 901 drop` first in the guest's output chain — before `ct state established,related accept`, so an agent cannot ride a conntrack entry that loftd opened. A guest assertion fails the evaluation if that rule moves behind the conntrack shortcut, disappears, or the server stops listening on `127.0.0.1:<n>`; `loftdev check host` re-checks it from `agent-loft` (`verifyAgentLoopbackProbe`).

## Traps

- `RestrictSUIDSGID=` turns `openat2` into `ENOSYS`; `loftd` must not set it, and a Nix assertion enforces that.
- `PrivateTmp=` hides `/tmp/.X11-unix`, and Xvnc runs `-nolisten local`, so the four desktop units share `/tmp` (asserted).
- python-xlib ignores `FamilyWild` Xauthority entries, so setup also writes a `FamilyLocal` entry for the hostname.
- systemd `path = [...]` replaces `PATH`: tools an agent's shell needs belong in every agent and terminal unit, not only in `environment.systemPackages`.
- Agent and terminal sockets disable `DefaultDependencies`, or they cycle with `loft-setup` through `sockets.target` (asserted).
- `/status`'s `lastInput` folds ACP, terminal and VNC input from one shared `Control`; the portal's idle sweep is driven by it.
- Xvnc blacklists its peer after five connections that never authenticate (`BlacklistThreshold`, a 10 s timeout that doubles on every re-block) and answers them with the 3.3-style security type `0` and `Too many security failures`. Over a unix socket the peer is the socket path, which every viewer shares, so one probe connection per `/status` refused every later viewer, the controller included, while the viewer that was already connected kept its pixels; each refused connection also left `Xvnc` spinning on `XserverDesktop::handleSocketEvent: Invalid Socket`. `desktop.running` is therefore `addr.SocketExists` on the socket, and `loftd` dials it only to serve a viewer.
