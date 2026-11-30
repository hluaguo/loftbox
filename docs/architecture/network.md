# Network

Four layers keep guests apart and let them out only through the gateway and the proxy: the guest's own nftables, the host's nftables, Caddy's auth hand-off, and the egress proxy. The behaviour is recorded in `PRODUCT.md` §5 and §6.1.

## Guest interfaces

| NIC | Address | Purpose |
|---|---|---|
| TAP | `10.77.<n+1>.2/24`, default route via `.1` | outbound: gateway `/v1` and the egress proxy |
| SLiRP | `10.0.2.15/24`, no gateway, `restrict=on` | only so `hostfwd` reaches `loftd` on `:3080` |

The guest has no nameserver. `loft-setup` writes `gateway.internal → 10.77.<n+1>.1`, and proxy-aware clients let the proxy resolve names, so DNS cannot be used to exfiltrate (P5).

## Host firewall

`nix/modules/host/default.nix` sets the NixOS firewall (TCP 80 and 443, plus SSH from `deploy.sshAllowFrom` and `3001`/`3128` on each TAP interface) and adds an `inet loftbox` table on top: traffic from `loft-s*` to port 80 is redirected to the gateway's inference port, the input chain accepts only `{3001, 3128}` on that slot's own host address and drops the rest, and both directions of `forward` are dropped. The internal listeners (portal, gateway control, hostfwd) bind `127.0.0.1`; the portal and the gateway serve `/metrics` on those same listeners.

## Caddy

Both sites strip `X-Loftbox-*` from client requests first. The portal site proxies to `127.0.0.1:8090`. On the workspace site, `/_loftbox/*` goes to the portal and everything else runs `forward_auth` against the portal's `/auth` with `X-Loftbox-Auth-Request: 1`, copying `X-Loftbox-Backend`, `X-Loftbox-Tenant` and `X-Loftbox-Key`, then proxies to the backend with `flush_interval -1` so WebSockets and SSE pass through. Tenant content and `/admin` never share an origin (P8).

## Egress proxy

`internal/host/egressproxy`. Per request it resolves the tenant from the local TAP address and `slots/<n>/policy.json`, and the identity from `Proxy-Authorization`: `Basic <identity>:<HMAC(egress-identity.key, tenant + "\0" + identity)>`, which the proxy verifies without storing anything. Anything without valid credentials, such as Chromium, is identity `guest`.

Policy decides in this order: deny `localhost` and single-label hosts, deny internal suffixes, allow an agent's `signInHosts` when that agent is on `user` sign-in, deny the model provider hosts, apply the admin rules (exact host or `*.` wildcard, optionally scoped to one identity), deny IP literals, then fall back to the mode (`denylist` allows, `allowlist` denies). The upstream is resolved by the proxy and refused if it lands in RFC 1918, `100.64.0.0/10`, link-local, loopback or one of the host's own addresses; only ports 80 and 443 are dialled. A `CONNECT` is tunnelled only after the TLS ClientHello's SNI equals the host that policy approved. Every decision, and every tunnel's byte counts, is one JSONL line in `/var/lib/loftbox/egress/audit.jsonl`.

## Growth on the host

`retentionDays` (30) feeds two things: a logrotate rule for `/var/lib/loftbox/egress/audit.jsonl` that rotates daily, keeps 30 compressed generations and uses `copytruncate`, and `gateway.json`'s `requestRetentionDays`. A file per day has no size cap, so a tenant in a retry loop can fill the data disk inside a single day; the audit line is written per request, and tunnels carry no idle deadline, so a long tunnel is one line but an unbounded byte count.

What grows, and what bounds it:

| State | Grows with | Retention |
|---|---|---|
| `gateway/gateway.db` `requests` table | one row per inference request, about 168 bytes each | `retentionDays` (30): the gateway deletes rows older than that at startup and at most once an hour, so the table holds one retention window of traffic and the file plateaus at its peak, since SQLite reuses the freed pages instead of shrinking |
| `portal.db` | tenants, sessions, events, enter codes | expired sessions, enter codes and session links are deleted hourly; events are never pruned |
| `tenants/<T>/session-backups/` | one ZIP per distinct session backup | none: kept until the operator removes them or the tenant is deleted |
| `tenants/<T>/state.img` | guest sessions, workspace, vaults | `guest.stateMiB`, checked only to be at least 1024 MiB |
| `/var/log/journal` | every host unit, Caddy and the portal included | systemd's default, `SystemMaxUse` = 10% of the filesystem capped at 4 GiB; nothing here sets it |

## Traps

- Policy is polled from the gateway control API and fails closed: no policy, no traffic.
- `Proxy-Authorization` is stripped before forwarding.
- `*.example.com` matches subdomains, not `example.com`; add the bare host as its own rule.
- The proxy re-reads `policy.json` per request, so slot state is always current and always a file read.
- `policy.json` sits in `slots/<n>` rather than in the config share because the share belongs to one slot's uid and the proxy, which runs as `loftbox-egress`, has no business opening a tenant's credentials. The file carries the tenant id, the default agent and the agents' `signIn`/`signInHosts`, never an egress token: the tokens stay in the share's `agents.json`, and a leaked one is useless against another slot because the proxy recomputes `HMAC(tenant, identity)` for the tenant of the slot it was called on.
- Tunnels have no idle deadline after the handshake.
