# Host

`loftbox` is one static binary with host services and operator commands (`cmd/loftbox/main.go`): `portal`, `gateway`, `egress-proxy`, `init`, `deploy`, `rollback`, `secrets` and `qemu-args`. What it does is recorded in `PRODUCT.md` §2–§6, §9 and §11; this page maps the code behind it.

## Code map

| Path | Purpose |
|---|---|
| `internal/host/portal/server.go` | HTTP surface, `/auth` (Caddy `forward_auth`), cookies, routes |
| `internal/host/portal/oidc.go` | discovery, PKCE (S256), nonce, token exchange, ID token verification |
| `internal/host/portal/admission.go` | per-preset allow rules and roles |
| `internal/host/portal/slots.go` | slot layout: tenant dirs, the slot's config share and `policy.json`, `slots/<n>/state.img` symlink |
| `internal/host/portal/lifecycle.go` | VM manager: wake queue, bind, `awaitReady`, idle sweep, stop, release |
| `internal/host/portal/agents.go` | agent policy: defaults, per-tenant overrides, sign-in mode |
| `internal/host/portal/sessioncontrol.go`, `sessionbackup.go`, `admin_sessions.go` | direct host-to-guest session control, validated backup archives, and the admin Sessions API |
| `internal/host/portal/config.go` | `portal.json` and the checks it must pass at startup |
| `internal/host/portal/store.go` | SQLite `portal.db`: tenants, sessions, events, enter codes, agent policy |
| `internal/host/portal/admin.go`, `gatewayclient.go` | `/api/admin/*`, and the proxy to the gateway control API |
| `internal/host/portal/webdist/` | the `web/portal` and `web/admin` builds; the checked-in `index.html` placeholders stand in for a plain `go build` |
| `internal/host/egressproxy/` | the proxy (see [network.md](network.md)) |
| `internal/host/slotvm/` | `slotvm.go`: QEMU argv for one slot; `memory.go`: available host memory |
| `internal/shared/addr/` | slot arithmetic: TAP names, host and guest IPs, hostfwd, binds |

## Sign-in and the workspace cookie

`PRODUCT.md` §3. `login` mints state, nonce and verifier and keeps them in an in-memory `pending` map (capped at 10000), binds them to the `loftbox_oidc` cookie, then redirects to the IdP. `callback` checks state against the cookie and the map, exchanges the code with the verifier, verifies signature, issuer, audience, expiry and nonce, then admits and upserts the tenant. Tenant ids come from `internal/shared/tenant` as `(issuer, sub)`; email is a display attribute only (P6).

A first sign-in creates the tenant directory and its gateway key. The portal then sets `loftbox_session` on the portal origin and redirects to `<workspaceUrl>/_loftbox/enter?code=…`, a single-use code valid for 60 s, which `enter` redeems for `loftbox_ws` on the workspace origin. Every workspace request after that goes through `/auth`, which resolves the cookie to a slot and returns `X-Loftbox-Backend`, `X-Loftbox-Tenant` and `X-Loftbox-Key`.

Signing out is a `POST` on whichever origin the browser is on. Both calls go through `endBrowserSessions`, which revokes this browser's portal session, its linked workspace sessions and any outstanding entry codes; other browsers of the same user stay signed in. `POST /logout` on the portal answers `302`. `POST /_loftbox/logout` on the workspace origin needs a same-origin `Origin` or `Referer`, resolves `loftbox_ws`, drops the workspace cookie and leads to `<publicUrl>/?signedout=1`: with `303`, or with an HTML page carrying `Refresh` when the request accepts HTML. Both refuse `GET` with `405`, and neither can be triggered by a link or image on another site. `loftbox deploy` probes `GET /_loftbox/enter` on the workspace origin, which redirects without a code and changes nothing.

## Slots and VM lifecycle

`PRODUCT.md` §4. State lives under `StateDir`: `tenants/<T>/state.img`, plus per slot `config/` (a real `2770 loftbox-portal:loftbox-slot-<n>` directory the guest sees as its read-only config share), `policy.json` and the `state.img` symlink the guest sees as its volume. On start, `manager.rebuild` reads each slot's `policy.json` and unit state: a bound, active slot resumes as `starting`, anything else is stopped and unlinked, so `policy.json` and systemd are the source of truth. A slot share that is still a symlink from the pre-per-slot-uid layout is removed rather than followed.

`wake` queues the tenant, `dispatchLocked` binds the first free slot, and `awaitReady` polls `loftd /status` through the hostfwd port until `ready` or `ReadyTimeout`. `bindLocked` refuses a slot whose share is not the `2770` directory `tmpfiles` creates for that slot's group (`layout.checkSlotShare`, gid through `Deps.SlotGIDs`), so a host whose `capacity` grew since the last boot fails the bind instead of writing a credential into a writable directory. After writing, `checkShareFiles` confirms every file landed in the slot's group, which fails when the directory lost its setgid bit. `sweep` polls every bound slot, folds `lastInput` from the guest into `lastAction`, and stops the unit when the tenant is idle, no turn is in flight and no human holds the desktop. Before that stop it attempts a session backup and checks again that the VM is still idle; a failed backup is recorded and does not keep the VM up. `stop` then releases the slot, which empties the share and removes `policy.json` (`layout.unlink`): the tenant keeps its volume and no credential, and the next bind issues both again. QEMU runs as `loftbox-slot-<n>`, the share's group owner, so no other slot's QEMU can open a bound tenant's `loftd.key` or `gateway.env` — see [tenancy.md](tenancy.md).

## Packing

`capacity` is derived at eval time:

```
capacity = (hostMemMiB - hostReserveMiB) / guest.memMiB        (Nix integer division)
```

With the shipped defaults (`hostReserveMiB = 8192`, `memMiB = 6144`):

| `hostMemMiB` | `capacity` | guest RAM | left after the guests | left per slot |
|---|---|---|---|---|
| 12288 (dev VM, `memMiB = 3072`, reserve 4096) | 2 | 6144 | 6144 | 3072 |
| 32768 | 4 | 24576 | 8192 | 2048 |
| 65536 (the example profile) | 9 | 55296 | 10240 | 1138 |
| 131072 | 20 | 122880 | 8192 | 410 |
| 262144 | 41 | 251904 | 10240 | 250 |
| 1568768 | 254 (`maxSlots`) | 1560576 | 8192 | 32 |

Because the division truncates, `capacity * memMiB + hostReserveMiB <= hostMemMiB` always holds: the reserve is never eaten by a guest. What the formula leaves out is everything a slot costs besides its guest RAM. `hostReserveMiB` is a single fixed number that has to absorb the host services (systemd, Caddy, the portal, the gateway with its SQLite file, the egress proxy: a few hundred MiB) plus one QEMU process per slot (QEMU's own RSS, virtio-blk, 9p with `msize=262144`, and two virtio-net devices; budget 128-256 MiB per slot, not measured here). The slack is always between 8192 and 14335 MiB, so the per-slot share of it falls as the host grows: 256 MiB per slot runs out at 32 slots, which is `hostMemMiB = 204800`. Above that the arithmetic under-reserves and a full host is a host waiting for the OOM killer. The alternative fix, which would change capacity at the shipped defaults (`9` slots becomes `8` on 64 GiB), is a per-slot overhead term in the formula:

```
capacity = (hostMemMiB - hostReserveMiB - hostServicesMiB) / (guest.memMiB + overheadMiB)
```

Two assertions keep the arithmetic honest, and both pass at the shipped defaults:

- `capacity * guest.memMiB + hostReserveMiB <= hostMemMiB`, so an explicit `capacity` cannot claim more guest RAM than the host has (`capacity = 20` with `memMiB = 6144` on a 64 GiB host declares 122880 MiB and is refused).
- `capacity * guest.overheadMiB + hostServicesMiB <= hostReserveMiB`, the reserve's actual job. With `hostServicesMiB = 1024` and `guest.overheadMiB = 256`, the fixed 8192 MiB reserve covers 28 slots (`1024 + 28 * 256 = 8192`), so the assertion first fires at `capacity = 29`, `hostMemMiB = 186368` (182 GiB); at `capacity = 41` (`hostMemMiB = 262144`) it needs 11520 MiB against the 8192 MiB reserve, 3328 MiB short. `nix eval` of that host reports the number in the message, which names the `hostReserveMiB` to set. The `262144` and `1568768` rows above are therefore arithmetic, not configurations that evaluate with the default capacity; the largest `hostMemMiB` that does is `186367`, at `capacity = 28`. Both figures are budgets, not measurements: the per-slot overhead is QEMU's own RSS and device buffers, which no test here can size without booting a guest.

No assertion covers these:

- **CPU.** Nothing ties `capacity * vcpu` to the host's cores: the dev VM fills its 4 cores exactly with 2 slots × 2 vCPU, while the 64 GiB example profile declares 18 vCPU threads and `hostMemMiB` records no core count to check them against.
- **Declared memory.** `hostMemMiB` has no default and is never compared with the machine's `MemTotal`; a wrong value silently overcommits. `-m 6144M` is a ceiling: QEMU does not reserve it (`-mem-merge on`, no hugepages, no balloon), so a slot's allocation never fails at launch.
- **A refused wake.** `dispatchLocked` reads `MemAvailable` from `/proc/meminfo` (`slotvm.ProcMeminfo`, injected through `portal.Deps.Memory`) before it binds the first queued tenant, and leaves the queue alone when the host has less than `guest.memMiB + guest.overheadMiB` free. The tenant stays `queued` with a `reason` naming both figures and the levers (`guest.memMiB`, `capacity`, freeing memory), and `loftbox_portal_wake_memory_refusals_total` counts the refusal. An unreadable `meminfo` logs and lets the wake through, since refusing every wake on a broken `/proc` would take the product down. Slot count and memory are both checked, so a host with free slots and no free RAM no longer starts a guest for the OOM killer to pick.

## Traps

- `manager.mu` is held across `bindLocked`, which issues gateway calls, writes the config share and starts the unit, and `freeSlotLocked` asks systemd about each slot. `/auth` takes the same mutex on every request, so a bind delays every other tenant's requests for its duration.
- `/auth` answers 404 unless the request carries `X-Loftbox-Auth-Request: 1`, which only Caddy's `forward_auth` sets.
- Mutating requests on the portal origin need a matching `Origin` or `Referer`. That same-origin check is the only CSRF defence on `/api/admin/*`; there are no tokens.
- `newToken` reads 32 bytes through `io.ReadFull` and returns the error, and every caller answers 500 without a session. A token source that has failed would otherwise hand out the same all-zero token to every session.
- `/api/admin/gateway/{path...}` matches `PathValue`, which is unescaped, so `%2e%2e` arrives as a real dot segment. `adminGateway` refuses those itself instead of letting the gateway's mux normalise them into an upstream `307`.
- Admin suspend disables the gateway key before it stops the VM, so a unit that will not stop cannot leave a suspended tenant's key live.
- `Units`, `Imager` and `StatusProber` are interfaces so the portal tests run against fakes (`portal_test.go`, `admission_test.go`); slot wiring itself is tested in `internal/host/slotvm`.
- `awaitReady` records a `running` event even when the VM was stopped or rebound while it waited.
- The config share has to be readable by the QEMU process, and microvm.nix runs one `microvm@` template with a single `User`/`Group` for every slot. Loftbox therefore gives each slot its own `loftbox-slot-<n>` user and sets it in the instance's drop-in, which is the one per-slot host knob microvm.nix offers (`overrideStrategy = "asDropin"`); the share is `2770 loftbox-portal:loftbox-slot-<n>` and the setgid bit is what puts each file in the slot's group. `microvm.extraGroups` no longer includes `loftbox-vm`: the files the old layout left group-readable, `loftd.key` and `gateway.env` above all, are now readable by one slot's uid. The helpers microvm.nix keeps on `microvm` or root (`microvm-set-booted@`, `microvm-tap-interfaces@`) read no share.
- `loftbox-portal` keeps `Group = "loftbox-vm"` and the `slots/` and `tenants/` directories keep it too, so a slot user can search the two parents it needs (`slots/` to reach its own share, `tenants/` for its `state.img`).
- `slots/<n>` itself needs its own tmpfiles rule: `systemd-tmpfiles` creates a missing parent of a `d` line `0755 root:root`, so without it the portal could not write `policy.json` or the `state.img` symlink into a directory it does not own.
