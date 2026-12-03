# Loftbox

Loftbox is a self-hosted AI workplace for organizations. Users sign in through an OIDC provider and each gets their own virtual machine, with an agent, a desktop the agent can drive, and a workspace that persists between sessions. The workspace UI belongs to Loftbox, and the agent behind it is any [Agent Client Protocol](https://agentclientprotocol.com) agent the operator installs, so switching agents changes the backend, not the interface. Model traffic routed through the gateway keeps operator-owned provider keys outside the guests and enforces per-user budgets. The host, the guest image, the gateway and the UIs run on one KVM host, are built from one Nix flake and configured through one NixOS module.

Loftbox deploys to any x86_64 Linux machine with KVM reachable over SSH, described in one `loftbox.yaml` and installed with `loftbox deploy` (§11).

Loftbox is operated on the organization's infrastructure. It ships secure defaults and leaves every policy to the operator, who sets it in configuration (`loftbox.yaml` or the NixOS module). There is no runtime admin console: changing a policy means changing the configuration and redeploying. The properties below say which defaults the operator can loosen. Where safety and an agent working without setup pull apart, Loftbox contains the agent (its VM, its own user, gateway-held keys) rather than limiting what it may try: egress is open by default, and agent turns and sessions have no length cap unless the operator sets one.

This document records the product as it stands at the commit you are reading. It changes with the product, in the same commit as the code, and its Status section says which parts exist. The [product strategy](docs/product-rules/STRATEGY.md) describes the intended direction, not additional functionality already shipped.

## Status

Everything this document describes is built, unless it says otherwise in place. The host services, the guest, the gateway, the egress proxy, the ACP layer and the three web apps are in this repository, the flake builds all of them, and the Go binaries embed the built apps (`web-portal` in `loftbox`, `web-workspace` and `web-desktop` in `loftd`). A plain `go build` embeds placeholder pages instead.

Not built:

- Scheduled tasks and reminders ([proposal](docs/roadmap/scheduled-tasks.md)).
- Backups. The tenant volumes under `/var/lib/loftbox/tenants/` are the operator's to back up.
- The egress proxy counts its decisions but serves no metrics endpoint (§8).
- There is no CI. `loftdev check` on the developer's machine is the gate (§14).

What is planned next is in [docs/roadmap](docs/roadmap/README.md).

## 1. Properties

| # | Property | Enforced by |
|---|---|---|
| P1 | One tenant per VM at a time. A guest boots with exactly one tenant's volume and config, and everything writable outside that volume is tmpfs, so nothing carries over when a slot is reused. | slot binding (§4), guest image (§7) |
| P2 | No operator-held provider key enters a guest. A guest holds its own gateway key and, only for agents the operator has configured for user sign-in, the user's own subscription credential. | key delivery (§6), agent policy (§7.4) |
| P3 | The portal is the only user-facing service. Everything else binds `127.0.0.1` or a TAP host address. | listeners (§2), host nftables (§5) |
| P4 | Guests can't reach each other, the host's loopback, the LAN, or cloud metadata. | host nftables, SLiRP `restrict=on` (§5) |
| P5 | A guest's only way out is the gateway's `/v1` and the egress proxy. Guests have no DNS server. | host nftables `forward` drop, guest `/etc/hosts` (§5) |
| P6 | Tenant identity is `(issuer, sub)`, never email. | portal (§3) |
| P7 | Secrets never go in `/nix/store`. | file layout (§9) |
| P8 | Tenant content is served only from the workspace origin, never from the portal origin. | Caddy sites (§5.4) |
| P9 | Guest RAM is never exactly 2048 MiB (QEMU `microvm` hangs), and TAP names are at most 15 characters. | Nix assertions |
| P10 | By default, a provider never fetches or executes anything for a guest: requests carrying provider-hosted tools (web search, web fetch, code execution, file search, remote MCP) are refused. The operator can allow individual tool types, each with a price, in the gateway configuration. Traffic from agents on user sign-in doesn't pass the gateway, so it isn't covered. | gateway request checks (§6), agent policy (§7.4) |

## 2. Components

```
                    Browser
          portal origin │      │ workspace origin
                        │      │ HTTPS :443
                 ┌──────▼──────▼──┐        ┌──────────────┐
                 │ Caddy          │◄──────►│ OIDC IdP     │
                 └──────┬─────────┘        └──────────────┘
                        │portal + forward_auth        
                 ┌──────▼──────┐   internal :3000  ┌────────────────────────┐
                 │ portal      │◄─────────────────►│ gateway (headless)     │──► providers
                 │ :8090       │                   │ control 127.0.0.1:3000 │    (keys on host)
                 └──────┬──────┘                   │ inference TAP .1:3001  │
              systemctl │                          └────────▲───────────────┘
          microvm@slot-N│                                   │ /v1        ┌──────────────┐
                        │                                   │            │ egress proxy │──► internet
                        │                                   │            │ TAP .1:3128  │
                        │                                   │            └──────▲───────┘
                    ┌───▼───────────────────────────────────┴───────────────────┴───┐
                    │ guest · slot N · tenant T                                     │
                    │  loftd :3080         UI proxy, desktop, gate                  │
                    │  agents              ACP over stdio, loftd only               │
                    │  cua-computer-server :8000 (loopback)                         │
                    │  Xvnc :1 · openbox · Chromium                                 │
                    └───────────────────────────────────────────────────────────────┘
```

| Component | Binary | Listens | Role |
|---|---|---|---|
| Caddy | `caddy` | `:443`, `:80` (ACME + redirect) | TLS, header stripping, `forward_auth`, routing |
| portal | `loftbox portal` | `127.0.0.1:8090` | OIDC sign-in, sessions, tenant registry, slot binding, VM lifecycle, idle stop |
| gateway | `loftbox gateway` | control `127.0.0.1:3000`; inference on each TAP host IP `:3001`, which nftables redirects guest port `80` to (§5.3) | Pass-through `/v1` proxy for each provider's native format, virtual keys, budgets, pricing, request log |
| egress proxy | `loftbox egress-proxy` | each TAP host IP `:3128` | HTTP/CONNECT proxy with domain policy and audit |
| loftd | `loftd` (guest) | `10.0.2.15:3080` | The only inbound listener in the guest |
| agents | per agent, default `loft-agent` (guest) | none; stdio over `/run/loft/agents/<name>.sock`, reachable by `loftd` only | ACP agents (§7.4) |

The gateway is headless: its inference listener serves the provider API paths only (§6), and its loopback control listener (`127.0.0.1:3000`) is called only by the portal (`gateway-admin.token`) and the egress proxy (`egress-policy.token`, read-only).

### 2.1 Tech stack

| Layer | Technology |
|---|---|
| Host services | Go, one static binary `loftbox` (portal, gateway, egress proxy, secrets) |
| Guest services | Go, a separate static binary `loftd`, so the guest image carries no host or gateway code |
| Agents | Any agent speaking [ACP](https://agentclientprotocol.com) v1 over stdio. The default, `loft-agent`, is TypeScript on Node 24, built on [`@earendil-works/pi-agent-core`](https://www.npmjs.com/package/@earendil-works/pi-agent-core) for the native agent runtime and [`@earendil-works/pi-ai`](https://www.npmjs.com/package/@earendil-works/pi-ai) for every provider wire format and `@agentclientprotocol/sdk` for ACP. The optional `loft-claude` is TypeScript on Anthropic's Claude Agent SDK, and `loft-codex` is TypeScript on the published Codex app-server protocol. |
| Gateway | Go, first-party pass-through proxy (`gateway/`) linked into `loftbox` |
| Web UIs | SolidJS 2, [UI SDK](https://ui-sdk.dev/docs) (`@ui-sdk/solid`) for behaviour and accessibility, Tailwind CSS styled only through the Loftbox design system in `web/shared`, TypeScript. Each app is a Vite single-page app built in its own Nix derivation and embedded with `go:embed` in `loftbox` or `loftd`: `web/portal` in `loftbox`, `web/workspace` and `web/desktop` in `loftd`; Go binaries embed only the apps they serve. |
| Web tests | Vitest with happy-dom for `web/workspace`, `web/portal` and `web/desktop` (§14). |
| Build | Nix flake: `buildGoModule`, pnpm 12 with fixed-output deps for `agent/`, `claude/`, `codex/`, `web/`, NixOS modules for host and guest |
| Storage | SQLite (`modernc.org/sqlite` in Go, `node:sqlite` in the agent) |
| Lint | `gofmt`, `go vet` and `tsc` (§13) |

| App | Served by | Served at | Contents |
|---|---|---|---|
| `web/workspace` | `loftd` | `/` on the workspace origin | sessions with any configured agent over `/acp/ws`, files, desktop and terminal panes, Available tools, Settings |
| `web/shared` | (library) | — | the Loftbox design system (Tailwind theme tokens and components built on UI SDK) and the API clients |
| `web/portal` | `loftbox portal` | `/login`, `/wake` and the other pages on the portal origin | sign-in, signed-out, failure and wake pages |
| `web/desktop` | `loftd` | `/desktop/` on the workspace origin | the desktop pane's noVNC viewer over `/desktop/ws`, with the control lock |

Provider wire formats are pi-ai's job: Loftbox writes no provider adapters, and upgrading provider support means bumping the pinned pi-ai version. The host runs only Go plus third-party processes (Caddy). The guest runs `loftd` (Go), the configured agents (by default `loft-agent`, Node), and third-party `cua-computer-server` (Python, pinned in Nix), Xvnc, openbox and Chromium. The repo has no Python service code and no shell scripts. Developers use `loftdev` for local tooling and fixtures. Operators use `loftbox` for deployment and host services.

| Command | Does |
|---|---|
| `loftdev lint [--only go\|web]` | `gofmt`, `go vet` and the TypeScript typechecks (§13) |
| `loftdev check [--nix]` | lint, then every Go and JS test suite; `--nix` adds `nix flake check` (§14) |
| `loftdev test <pkg\|app>` | one Go package or one app's test suite |
| `loftdev up` / `down` / `status` / `ssh <cmd>` | dev host VM lifecycle (stub by default; `up --deepseek-key-file <path>` selects one workspace slot and real DeepSeek Flash with a $2 per-tenant default budget) and Dex demo accounts (`alice`, `bob`, `carol` @ `loftbox.test`, password `loftbox`). `up` and `status` print the portal and workspace URLs, the running `microvm@slot-*` slots, and the `/etc/hosts` lines for the two origins when the host cannot resolve them. |
| `loftdev web <app>` | Vite dev server for one `web/` app on its real hostname at port 5173, with the backend paths proxied to the dev host VM |
| `loftdev stub-provider` | standalone server for the shared local model fixture; the dev VM uses `cmd/loftdev/stub-models.json`. The dev configuration also supplies Dex demo accounts. |
| `loftbox init` / `deploy` / `rollback` | deployment from `loftbox.yaml` (§11) |

## 3. Identity

### 3.1 Sign-in

Browser → `/login?provider=<name>` → portal sets a state cookie, nonce and PKCE (S256) verifier → IdP → `/callback` → portal verifies the ID token (signature, `iss`, `aud`, `exp`, `nonce`) → admission → tenant upsert → `loftbox_session` cookie on the portal origin → redirect to the workspace origin (§3.4).

| Preset | Issuer | Admission inputs |
|---|---|---|
| `google` | `https://accounts.google.com` | `hd`, `email` with `email_verified` |
| `microsoft` | `https://login.microsoftonline.com/<tenantId>/v2.0` | `tid` (must equal `tenantId`), and `allowGroups` against `groups` or `roles`. Email is never used for admission, and email rules are refused at evaluation. |
| `generic` | any discovery URL | `email` with `email_verified`, `groupsClaim` (default `groups`) |
| `dex` | the Dex issuer, dev only | as `generic` |

### 3.2 Tenants and admission

- `tenant_id = "t_" + lower(base32(sha256(issuer + "\x00" + sub)))[0:16]`. Email and name are display attributes, refreshed on each sign-in.
- One person signing in through two providers gets two tenants. Loftbox doesn't link accounts.
- Admission per provider: `denyEmails` refuses first, then any matching allow rule admits: `allowEmails` and `allowDomains` (Google matches `hd`), and `allowGroups` on the presets that read groups. A provider with no allow rule admits nobody.
- Every admitted user is the same kind of user. There are no roles.
- The first admitted sign-in creates the tenant, its gateway key (with the default budget) and `/var/lib/loftbox/tenants/<T>/`.

### 3.3 Sessions

- **Sign out** is a `POST /logout` on the portal origin, or a `POST /_loftbox/logout` on the workspace origin, and either call revokes this browser’s portal session, its linked workspace sessions and any outstanding workspace entry codes. The same user's other browsers and devices stay signed in. `GET /logout` and `GET /_loftbox/logout` are refused with `405`, so a link or image on another site cannot sign a user out. The workspace call also needs a same-origin `Origin` or `Referer`, drops `loftbox_ws`, and lands on the portal's signed-out page.
- `loftbox_session` is an opaque 256-bit id (`HttpOnly; Secure; SameSite=Lax`) that expires 8 h after sign-in. Admission is rechecked at every sign-in. Loftbox stores no refresh tokens, so a user removed at the IdP, or no longer matched by the allow rules, loses access when their session expires.

### 3.4 Workspace origin

Tenant content lives on `workspaceUrl` (for example `https://ws.loft.example.com`), which is a different origin from `publicUrl`. After sign-in, the portal redirects to `<workspaceUrl>/_loftbox/enter?code=<c>`, where the code is single-use and valid for 60 s. The portal redeems it and sets `loftbox_ws` on the workspace origin. Every other workspace request goes through `forward_auth` to the portal, which resolves the cookie to the tenant and returns the backend. The portal cookie never reaches tenant content.

## 4. Tenancy and VMs

### 4.1 Slots

microvm.nix declares VMs at build time, and users appear at runtime. Loftbox declares `capacity` identical **slots** and binds tenants to them at runtime.

| Per slot *n* (0-based) | Value |
|---|---|
| unit | `microvm@slot-<n>` |
| TAP | `loft-s<n>`, created by networkd at host boot, host address `10.77.<n+1>.1/24` |
| guest address | `10.77.<n+1>.2/24`, static, derived from `loft.slot=<n>` on the kernel cmdline |
| hostfwd | `127.0.0.1:<13080+n>` → `10.0.2.15:3080` |
| slot user | `loftbox-slot-<n>`, QEMU's `User=`/`Group=` and the owner of TAP `loft-s<n>`; a system user in groups `kvm` and `loftbox-vm` |
| volume | `/var/lib/loftbox/slots/<n>/state.img` → symlink to the tenant's image |
| config share | `/var/lib/loftbox/slots/<n>/config`, a real directory `2770 loftbox-portal:loftbox-slot-<n>`, 9p read-only at `/etc/loft` |
| slot policy | `/var/lib/loftbox/slots/<n>/policy.json`, read by the egress proxy (§6.1) |

**Bind** (under one portal-wide lock, so a tenant is never bound twice):

1. Pick a free slot whose unit is inactive.
2. Refuse the slot unless `slots/<n>/config` is `2770` owned by group `loftbox-slot-<n>`, which is what `systemd-tmpfiles` creates for every slot in `capacity`. This is the fail-closed guard on a host whose `capacity` grew after the last boot.
3. Point `state.img` at `/var/lib/loftbox/tenants/<T>/state.img` (sparse ext4, created on first bind).
4. Write `identity.json`, `gateway.env`, `loftd.key`, `models.json` and `agents.json` into the config share. `agents.json` lists the agents this tenant may use, each with its sign-in mode and egress token (§6.1). The setgid directory gives every file group `loftbox-slot-<n>`, so the slot's own QEMU is the only process outside `loftbox-portal` that can open them: no other slot's QEMU, and not the egress proxy. Write the token-free `policy.json` beside the share for the proxy. The share is readable only by root in the guest.
5. Record the binding and start the unit.

**Release** happens after the unit stops: the `state.img` symlink and `policy.json` are removed, the share is emptied (including `gateway.env` and `loftd.key`) and the slot is freed, so a stopped tenant leaves no credential on the host. The next bind issues a new key pair. A tenant directory never holds a credential, bound or not. When the portal starts, it rebuilds slot state from `policy.json` and the systemd unit states, and it releases any slot whose unit is inactive. The portal manages units through a polkit rule scoped to `microvm@slot-*`.

When every slot is busy or available host memory is insufficient, the wake page polls until capacity is available and distinguishes the two reasons for waiting. A failed network request offers a retry; an expired sign-in offers a way back to sign-in. Adding users never needs a rebuild. Changing the guest image or `capacity` does.

### 4.2 VM lifecycle

```
 stopped ──open workspace──► queued ──slot free──► starting ──loftd ready──► running
    ▲                                                  │                       │
    │                                                  └──timeout──► failed    │
    └───────────────────── idle stop ◄──────────────────────────────────────┘
```

- **Ready:** the portal polls `loftd /status` until `ready=true`. After 120 s the VM is `failed`: the unit is stopped and the slot released.
- **Idle:** the VM stops after `idleTimeout` (default `30m`) with no user actions (mutating HTTP requests, prompts and permission answers on `/acp/ws`, or input on `/desktop/ws` and `/terminal/ws`; open WebSockets and status polls don't count) **and** nobody holds desktop control **and** `busy=false`, where `busy` means some ACP prompt turn is in flight. An agent mid-task keeps its VM, while an idle browser tab doesn't. The portal checks every 15 s, and before an idle stop it attempts a session backup (§6) and checks again.
- **Updates:** slot units don't restart when the closure changes. A running guest keeps its image and picks up the new one on its next start.

### 4.3 Resources

| Option | Default |
|---|---|
| `guest.memMiB` | `6144` (the assertion rejects `2048`) |
| `guest.vcpu` | `2` |
| `guest.stateMiB` | `20480` (at least `1024`) |
| `guest.overheadMiB` | `256`: host RAM one slot needs beside its guest RAM |
| `capacity` | `4`: workspaces that may run at once, at most 254 |

Size `capacity × guest.memMiB` to fit the host. At runtime the portal leaves a wake queued while the host has too little memory available for another slot, so an oversized `capacity` degrades into a queue rather than an out-of-memory host.

QEMU `microvm` machine type, with a read-only erofs store disk as root.

## 5. Network

### 5.1 Guest interfaces

| NIC | Address | Purpose |
|---|---|---|
| TAP | `10.77.<n+1>.2/24`, default route via `.1` | Outbound: gateway `/v1` and egress proxy |
| SLiRP | `10.0.2.15/24`, no gateway | Only so `hostfwd` reaches `loftd`. `restrict=on` blocks every connection the guest opens through it. |

The guest has no nameserver. `loft-setup` writes `gateway.internal → 10.77.<n+1>.1` to `/etc/hosts`. Proxy-aware clients let the proxy resolve names, so DNS can't be used as an exfiltration channel.

### 5.2 Guest firewall (`inet loft`)

```
input:   policy drop
         ct state established,related accept
         iif lo accept
         ip saddr 10.0.2.2 ip daddr 10.0.2.15 tcp dport 3080 accept
output:  policy drop
         oif lo tcp dport 8000 meta skuid != 901 (loftd) drop
         ct state established,related accept
         oif lo accept
         ip daddr 10.77.x.1 tcp dport { 80, 3128 } accept
```

Only `loftd` can reach the Cua server: the guest's output chain drops every connection to `127.0.0.1:8000` that does not come from its uid, before the conntrack shortcut, and a Nix assertion keeps that rule and the server's listen address together. Only `loftd` can reach the agent sockets (`/run/loft/agents/*.sock`, owner `loftd`, mode `0600`). Agents reach Cua only through `loftd`'s gated port `8001`. Xvnc runs with `-nolisten tcp` and an Xauthority file owned by `computer`, so the agent can't open the display. The guest firewall is defense in depth: it allows any slot's host address, because one image serves every slot. The host firewall is authoritative and limits a TAP to its own.

### 5.3 Host firewall

```
prerouting iifname "loft-s*": tcp dport 80 redirect to :3001
input   iifname "loft-s*":  tcp { 3001, 3128 } to that TAP's own host IP accept; drop the rest
forward iifname "loft-s*" drop;  oifname "loft-s*" drop
input   uplink:             tcp { 80, 443 } (+ 22 from deploy.sshAllowFrom)
```

Guests use port `80`; the gateway's inference listener is on `3001`. The internal ports (`8090`, `3000`, `13080+n`) bind `127.0.0.1`, and the metrics endpoints are on the first two. The egress proxy resolves each hostname itself and refuses upstream addresses in RFC 1918, `100.64.0.0/10`, `169.254.0.0/16`, loopback and the host's own addresses.

### 5.4 Caddy

| Site | Match | Handling |
|---|---|---|
| both | all | strip `X-Loftbox-*` from the client request |
| `publicUrl` | `/metrics` | `404` |
| `publicUrl` | everything else (`/login*`, `/callback`, `/logout`, `/wake`, `/healthz`, `/api/*`, `/assets/*`, `/`) | → portal (`127.0.0.1:8090`; `/` redirects to the workspace origin) |
| `workspaceUrl` | `/_loftbox/*` (enter, logout) | → portal |
| `workspaceUrl` | everything else | `forward_auth portal /auth` (copies `X-Loftbox-Backend`, `X-Loftbox-Tenant`, `X-Loftbox-Key`) → backend |

`X-Loftbox-Key` is the tenant's `loftd.key`. `loftd` compares it in constant time and checks `X-Loftbox-Tenant` against `identity.json`, so another host process that reaches a hostfwd port without the key gets nothing.

## 6. Gateway

`gateway/` is a pass-through HTTP proxy linked into `loftbox`. All translation happens in the agent's pi-ai client, so the gateway never translates between formats and never decodes messages. It reads only the top-level fields it governs and forwards the body otherwise unchanged, so provider-specific fields (`cache_control`, thinking signatures, reasoning items, structured outputs) survive.

- **Served formats:** each one at its native path, so a stock SDK works with only its base URL changed. A model is served on exactly one format, the one its upstream speaks, and a request on any other path returns `400`.

  | pi-ai API | Path | Upstreams |
  |---|---|---|
  | `openai-completions` | `POST /v1/chat/completions` | any OpenAI-compatible endpoint (OpenAI, vLLM, Ollama, OpenRouter, the dev stub) |
  | `openai-responses` | `POST /v1/responses` | OpenAI |
  | `anthropic-messages` | `POST /v1/messages` | Anthropic |

  `GET /v1/models` returns the key's entitled models.
- **Request checks**, before forwarding:
  - the virtual key is valid and its budget and rate limits aren't exhausted, and `model` is in `allowed_models`;
  - provider-hosted tools (P10): refused unless the key allows that type. The types are `web_search`, `web_fetch`, `code_execution`, `file_search` and `remote_mcp` (Anthropic `mcp_servers`, OpenAI `mcp` tools); all are off by default. A type can be allowed only once it has a price, and the gateway meters its calls from the provider's usage report (Anthropic `server_tool_use`, OpenAI tool-call output items) into `cost_usd`;
  - other fields that switch a hosted tool on count as that tool: `web_search_options` (`web_search`), `mcp_servers` (`remote_mcp`), `container` (`code_execution`);
  - on `/v1/responses`, `store` is forced to `false` and `previous_response_id`, `conversation`, `prompt` and `background` are refused; on `/v1/chat/completions`, `store` is removed. Nothing is stored at the provider or shared across tenants;
  - a remote URL in an image or file part, and any `file_id`, is refused (`provider_fetch_refused`), because the provider would fetch or look it up for the guest;
  - a request is at most 32 MiB and a response at most 64 MiB;
  - `service_tier` is removed;
  - the client's `Authorization` and `x-api-key` are replaced with the provider key, and only `content-type`, `accept`, `anthropic-version` and `anthropic-beta` are forwarded.
- **Usage metering** is done by the gateway, never trusted from the client: the final usage chunk on `/v1/chat/completions` (the gateway adds `stream_options.include_usage` when it's absent and drops the extra chunk from the client stream), `response.completed` on `/v1/responses`, and `message_start` + `message_delta` on `/v1/messages`, including cache read and write tokens.
- **Pricing:** `gateway/prices.json` is generated from the model catalog in the same pinned pi-ai version the agent uses, with `input`, `output`, `cache_read` and `cache_write` rates and any catalog pricing tiers. A provider entry in the gateway configuration can add or reprice models, with an optional display name and one-line description. A model without a price can't be entitled.
- **Virtual keys:** one per tenant (`loft-<T>`), carrying the configured default models, a USD budget with a reset period, a requests-per-minute limit, and an optional USD-per-hour spend limit, off by default. Every bind reissues the key from the current configuration and keeps the spend recorded in the current period, so a configuration change reaches each tenant on their next wake. Budgets are checked before each request, so overshoot is limited to requests already in flight. A request refused for its budget, hourly limit or rate limit gets `429` in the provider's own error format with the code `loftbox_budget`, and `Retry-After` when the limit has a known end (the hourly window or the next budget reset), so agents and SDKs can tell it from a provider outage.
- **Request log:** `{id, ts, tenant, model, provider, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, cost_usd, latency_ms, status}` in `gateway.db`, kept for `retentionDays`. Request and response bodies are never stored.
- **Key delivery:** at bind, the portal writes `LOFT_GATEWAY_KEY` to `gateway.env`, and writes `models.json` from the control API: each entitled model with its pi-ai `api`, its gateway `baseUrl`, its `name` (the configured display name, or the id), its optional `description`, context window, max output tokens and any `capabilities` (`reasoning`, `input`, `thinkingLevelMap`, `compat`) the operator set on the model.
- **Auth:** `Authorization: Bearer` or `x-api-key` on the TAP inference listener. On the loopback control listener (`127.0.0.1:3000`), `gateway-admin.token` lets the portal issue keys and read a tenant's models, and `egress-policy.token` only reads egress policy. The control API has no write endpoints for policy: policy is configuration.

Agents on user sign-in use their own provider accounts, so their model traffic is not included in gateway budgets or request logs.

### 6.1 Egress proxy

- **Modes:** `denylist` (default) or `allowlist`. The default is deliberate: agents install packages, clone repositories and read documentation without setup. An operator who wants default-deny sets `allowlist`. Rules are `{host, action, agent?}`, matching exact hosts or `*.` wildcards, for every identity or for one; a matching deny wins over matching allows. Independent protections for internal destinations and provider API hosts apply in both modes. The explicitly configured sign-in hosts for an agent on user sign-in take precedence over ordinary domain rules and provider-host blocks, subject to the network restrictions.
- **Identity:** the tenant comes from the TAP the request arrives on. Within a guest, each agent and the terminal authenticate to the proxy with `Proxy-Authorization` (the credentials are in their `HTTP_PROXY` URL). The token is `HMAC-SHA256(egress-identity.key, tenant + "\x00" + identity)`, so the proxy checks it without storing anything, and the portal computes it at bind. Requests without valid credentials, such as Chromium's, are identity `guest`. An agent on `user` sign-in has its `signInHosts` allowed for that agent only, in either mode.
- **CONNECT:** the host is checked against policy, then the TLS ClientHello SNI must equal it. IP-literal targets are denied unless allowed explicitly. Chromium's ECH is turned off by policy so the SNI is visible.
- **Audit:** one JSONL line per decision, `{ts, tenant, identity, method, host, port, action, bytes_up, bytes_down}`, in `/var/lib/loftbox/egress/audit.jsonl`.

## 7. Guest

### 7.1 Image

One NixOS closure is shared by every slot. The root is read-only erofs, `/var/lib/loft` is the tenant volume, `/etc/loft` is the read-only config share, and every other writable path (`/tmp`, `/var/log`, `/run`) is tmpfs.

| Unit | User | Role |
|---|---|---|
| `loft-setup` | root | reads `/etc/loft`; writes each `/run/loft/agents/<name>.env` (0600, owner `agent-<name>`) and `/run/loft/terminal.env` (0600, owner `loft`), `/run/loft/agents.json`, `/run/loft/models.json` (readable by `loftws`) and `/etc/hosts`; creates workspace dirs |
| `loftd` | `loftd` | inbound listener, workspace UI, ACP client, desktop and terminal WebSockets, computer-use gate, files, status |
| `loft-computer.path` → `loft-computer.target` | root | starts the desktop when `loftd` writes `/run/loft/computer-wake/request` |
| `loft-desktop` | `computer` (group `loftvnc`) | `Xvnc :1 -nolisten tcp -nolisten local -rfbunixpath /run/loft/desktop/vnc.sock` |
| `loft-desktop-wm`, `loft-desktop-browser` | `computer` | openbox; Chromium with its profile in `/var/lib/loft/browser` |
| `loft-computer-cua` | `computer` | `cua-computer-server` on `127.0.0.1:8000` |
| `loft-agent-<name>.socket` → `loft-agent-<name>@.service` | `agent-<name>` | one agent process per `loftd` connection (§7.4) |
| `loft-auth-<name>.socket` → `loft-auth-<name>@.service` | `agent-<name>` | `loftd pty -exec`: the agent's own command with a terminal sign-in method's arguments, in a PTY, for `/auth/<name>/terminal` (§7.4) |
| `loft-terminal.socket` → `loft-terminal@.service` | `loft` | `loftd pty`: a login shell in a PTY for `/terminal/ws` |
| `loft-vault.socket` → `loft-vault@.service` | root | `loftd vault`: creates, opens and resets an agent's encrypted home (§7.4) |

Every socket is owned by `loftd`, mode `0600`, and accepts at most 4 connections.

Workspace wake leaves Xvnc, Openbox, Chromium and the Cua server stopped. The first permitted agent computer command starts the desktop and waits for Cua readiness before forwarding the command; an explicit human **Take control** requests activation too. Status checks, tool discovery and opening the desktop viewer leave it asleep. Once started, the desktop stays up for the rest of that guest boot.

Each agent runs as its own user, `agent-<name>`, so no agent can read another's environment, credentials or home. The agent users, `loft` (the terminal) and `computer` (the desktop) share `/var/lib/loft/workspace` through the `loftws` group (`2770`, setgid, umask `0007`), so files Chromium downloads and files any agent writes are visible to all of them. `guest.packages` (default `git curl python3 ripgrep jq`) are added to `environment.systemPackages` and to every agent and terminal unit's `path`, because systemd's `path` replaces `PATH`.

### 7.2 `loftd`

| Path | Behaviour |
|---|---|
| `/` | `web/workspace`, built as `web-workspace` and embedded in `loftd`; a plain `go build` serves the placeholder page in `internal/guest/loftd/workspace/` |
| `/acp/ws` | the workspace UI's session channel (§7.5) |
| `/auth/<agent>/terminal?method=<id>` | a sign-in terminal for an agent on `user` sign-in: `loftd` looks up the method in the agent's own `authMethods`, refuses anything that isn't `type: "terminal"`, and sends its `args` and `env` to `loft-auth-<agent>.socket` (`Accept=yes`) in the first frame. When the process exits, `loftd` reconnects to the agent and tells every tab whether sign-in succeeded. |
| `/terminal/ws` | a shell as `loft` in the workspace, through `loft-terminal.socket` (`Accept=yes`); `loftd pty` frames data and resize messages over the socket. Its environment (`/run/loft/terminal.env`) has the gateway variables and proxy credentials for identity `terminal`, so CLI agents without ACP also work there. |
| `/desktop/` | noVNC viewer; `/desktop/ws` ↔ `/run/loft/desktop/vnc.sock`. `?control=1` takes control of the desktop. Watching alone does not start a dormant desktop. |
| `/desktop/wake` | `POST` requests desktop activation for an explicit human takeover; agent computer tools can activate it independently. |
| `/files/*` | directory listing, file `GET` (always `Content-Disposition: attachment`), `PUT`, `DELETE`, confined to the workspace with `openat2` + `RESOLVE_BENEATH`. A `PUT` writes a temporary file and renames it into place, creating any missing parent directories inside the workspace first. `If-None-Match: *` atomically creates a new file or returns `412` when its name is already taken. |
| `/preview/*` | `GET` and `HEAD` for supported HTML, image, PDF and Office previews, confined to the workspace. Responses have an explicit type, inline disposition and a restricted content security policy; HTML, SVG and Office previews are sandboxed. HTML and SVG are limited to 4 MiB, other supported media and Office files to 32 MiB. Word, Excel and PowerPoint render escaped, read-only content previews with bounded XML, rows and slides, never active document content. Downloads still use `/files/*`. |
| `/status` | `{"ready","account","busy","lastInput","agents","connectors","desktop","cua","disk"}`; `ready` means every agent's socket exists; `account` is the guest's `identity.json` (`tenant`, `email`, `name`, `role`, `portal`, `slot`) so the UI can show who is signed in without reaching the portal origin. `desktop.running` is whether the desktop's socket is there, and `/status` never opens a session on it: Xvnc blacklists a peer after five connections that never authenticate, and over a unix socket that peer is the socket itself (§7.5) |

### 7.3 Computer use

Loftbox packages [Cua](https://github.com/trycua/cua)'s `cua-computer-server` and puts a gate in front of it at `http://127.0.0.1:8001`, served by `loftd`. Agents reach it through MCP: every `session/new` carries a stdio MCP server, `loftd computer-mcp`, which runs as `loft`, exposes the gate as `computer_*` tools (screenshots as image content) and forwards each call to `:8001`. Any ACP agent gets the desktop this way without knowing about Cua. The gate treats each command as follows:

1. **Classifies** it as `observe` (screenshots, screen and cursor info, accessibility tree), `input` (mouse, keyboard, clipboard), `exec` (`run_command`) or `fs` (file commands). Unknown commands are denied.
2. **Applies policy:** kinds outside `guest.computer.allow` (default `observe`, `input`) are denied. While a human holds desktop control, `input` and `exec` are denied with `human_has_control`.
3. **Logs** `{ts, kind, action, decision}` to `/var/lib/loft/actions.jsonl`.
4. **Forwards** allowed commands. Denials use Cua's error shape, `{"success": false, "error": "<reason>"}`.

Keyboard tool guidance uses the Linux backend's lowercase key names (`enter`, `esc`, `tab`); combinations use `computer_hotkey` with separate keys, for example `["ctrl", "l"]`.

Nothing else in the guest can skip that list: Cua listens on `127.0.0.1:8000` only, and the guest firewall drops output to that port from any uid but `loftd` (`networking.nftables.tables.loft`, asserted in the guest module and re-checked from `agent-loft` by `loftdev check host`).

### 7.4 Agents

Any agent that speaks ACP v1 over stdio can run in the workspace:

```nix
services.loftbox.guest = {
  agents.loft = {
    label = "Loft";
    package = loftbox.packages.x86_64-linux.loft-agent;
    command = [ "loft-agent" "acp" ];
    env = { };
  };
  defaultAgent = "loft";
};
```

| Option | Meaning |
|---|---|
| `label` | name shown in the workspace UI |
| `package`, `command` | the agent and how to start it in ACP mode |
| `signIn`, `signInHosts` | `gateway` (default) or `user`, and the provider hosts that `user` sign-in needs (see Agent policy below) |
| `env` | extra variables. Values may reference `${LOFT_GATEWAY_URL}`, `${LOFT_GATEWAY_KEY}` and `${LOFT_DEFAULT_MODEL}`; `loft-setup` renders them into `/run/loft/agents/<name>.env` at boot, so the key never enters the Nix store. |
| `userEnv` | the variables for `user` sign-in, replacing `env` entirely, so a profile can run the provider's own client unmodified. They may not reference the gateway (asserted). Without it, `user` sign-in gets `env` minus every entry that references the gateway. |

Names match `[a-z][a-z0-9-]{0,15}` and `defaultAgent` must be one of them (asserted).

**Process.** `loft-agent-<name>.socket` listens on `/run/loft/agents/<name>.sock` with `Accept=yes`. Each connection starts `loft-agent-<name>@.service` as `agent-<name>` in `/var/lib/loft/workspace`, with the socket as stdin and stdout, stderr to the journal, `HOME=/var/lib/loft/agents/<name>`, and `ProtectSystem=strict` with only the workspace and that home writable. `loftd` opens one connection per agent on first use and runs every session of that agent over it. If the process exits, its in-flight turns fail and the next use reconnects.

**Environment** (`/run/loft/agents/<name>.env`):

| Variable | Value |
|---|---|
| `LOFT_GATEWAY_URL`, `LOFT_GATEWAY_KEY` | `http://gateway.internal`, tenant key |
| `LOFT_MODELS_FILE` | `/run/loft/models.json`: entitled models, default first, each with `id`, `name` (the configured display name, or the id), an optional `description`, `provider`, optional `capabilities`, `api` (pi-ai API id), `baseUrl`, `contextWindow` and `maxTokens` |
| `LOFT_DEFAULT_MODEL` | the first entry's `id` |
| `LOFT_WORKSPACE` | `/var/lib/loft/workspace` |
| `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` | `http://<name>:<egress token>@gateway.internal:3128` (§6.1); `NO_PROXY=localhost,127.0.0.1,gateway.internal` |

**ACP as `loftd` uses it.** `loftd` is the only ACP client. The browser never talks to an agent.

| Method | Use |
|---|---|
| `initialize` | `protocolVersion: 1`, with `fs` and `terminal` client capabilities off. Agents read files and run commands themselves, as their own user, inside their unit's sandbox; `loftd` never acts on an agent's behalf. |
| `authenticate` | for agents on `gateway` sign-in, never called: they reach models with the gateway key from their environment, and an agent that demands sign-in reports an error in the UI. For agents on `user` sign-in, `loftd` shows the agent's `authMethods` in the UI and calls `authenticate` with the user's choice; it advertises the `auth.terminal` capability, and a `type: "terminal"` method runs at `/auth/<agent>/terminal` as the agent's user with the agent's `HOME`, so the credential lands where the agent reads it, and the browser only carries keystrokes. Agents on `user` sign-in are also offered URL elicitation, so a device-code method (Codex's `chat-gpt-device-code`) sends the verification link and code to the UI; `loftd` only passes on `https` links to the agent's own `signInHosts`. When an agent answers `session/new` or `session/prompt` with ACP's auth-required error, `loftd` marks it `needsSignIn` in the `agents` frame until sign-in succeeds, and the failed turn reads *Sign in to \<Agent\> to continue.* Sign-in is reported done only once the credential works: for an agent advertising `agentCapabilities._meta.loftboxAccount`, `loftd` checks the provider account via `_loftbox/account/read` without creating a task. Otherwise, after a sign-in terminal exits 0 or a successful `authenticate`, `loftd` sends one `session/new` with the same `cwd` and `mcpServers` a real session gets and discards it without registering it or writing it to the session log; only then does it clear `needsSignIn` and send `authenticated` with `ok: true` and a fresh `agents` frame. A failed probe, like a non-zero terminal exit, sends `ok: false` with the agent's `authMethods` still in the frame, so the card keeps its methods for a retry, and the agent's error text goes to the journal rather than into a frame. Its `HOME` is `/run/loft/vault/<name>`, an encrypted volume that `loftd vault` opens as root with a key from the browser; `loftd` doesn't start the agent while that volume is locked. |
| `session/new` | `cwd` is the workspace; `mcpServers` includes the computer server (§7.3) and configured stdio connectors |
| `session/list` | independently discovers saved sessions for each enabled agent that advertises listing and loading, using its own guest identity and the workspace `cwd`; follows cursors, skips internal sign-in probes and sessions already represented in Loftbox |
| `session/prompt`, `session/cancel` | from the UI |
| `session/load` | resumes a session after the VM restarts, when the agent advertises `loadSession`. Otherwise older sessions stay readable but can't continue. |
| `session/set_config_option` | the model and mode choices the agent offers |
| `session/request_permission` | sent to every tab attached to the session; the first answer wins. With no tab open it waits, and the turn stays busy. |

`loftd` appends each session's prompts and `session/update` notifications to `/var/lib/loft/sessions/<id>.jsonl`, which begins with the agent, the agent's own session id, the title and the creation time, plus the config options, modes and models the agent returned. History and reconnection therefore work the same for every agent, whether or not it can load sessions; continuing a turn on a reconnected agent connection still needs it to advertise `loadSession`. It reads at most 16 MiB per line from an agent: a larger `session/update` fails that connection with a warning naming the agent and the limit, and the turn ends with the agent disconnected instead of the guest buffering the line. A screenshot's 8 MiB base64 PNG fits.

Existing tasks appear immediately; discovery refreshes the same task list in the background and after sign-in or vault unlock. A native session discovered in the tenant's configured agent and workspace has a stable Loftbox id derived from the agent name and native id. Opening it loads its ACP history into the guest's session log once, atomically, then attaches it like any other task. The agent retains its own session and is never prompted by import. Loftbox's timeline becomes authoritative for turns it observes; work performed independently through another client later is not guaranteed to appear. Listing does not load every conversation. An agent without the optional capabilities, a locked agent home or an agent that cannot list sessions does not prevent other tasks from appearing. Sessions from other devices, other tenants or provider cloud interfaces are not discovered.

**Agent policy.** The operator decides in Nix which agents the guest image contains; Loftbox ships no unfree package, so an unfree agent is the operator's opt-in through `nixpkgs.config.allowUnfreePredicate`. Every configured agent is offered to every tenant. The operator sets how each one signs in with `agents.<name>.signIn` and `agents.<name>.signInHosts`, or `agents.<name>.sign_in` in `loftbox.yaml`.

| Sign-in | Model traffic | Metering and P10 | Credential in the guest |
|---|---|---|---|
| `gateway` (default) | the gateway, with the base URL and key from the agent's environment | gateway budgets, request log and hosted-tool policy apply | the tenant's gateway key only |
| `user` | the provider directly, through the egress proxy, with the user's own subscription (Claude Pro or Max, ChatGPT) | none from Loftbox: usage counts against the user's subscription, and hosted tools follow the provider's rules | the user's credential, kept in the agent's `HOME` on the tenant volume and deleted with the tenant |

An agent on `gateway` sign-in should have provider-hosted tools off unless the operator allows them in the gateway configuration; otherwise the gateway refuses its requests and the user sees the `400`. Auto-update is off in every profile, since the package is pinned in Nix, and telemetry is off on `gateway` sign-in. On `user` sign-in the profiles run the provider's published, unmodified client and its own login flow, with supported configuration for the pinned package and credential storage. Profiles for Claude Code (`loft-claude` below, unfree because of Anthropic's SDK and binary) and Codex (`loft-codex` below) live in `nix/modules/agents/` (exported as `nixosModules.agents.claude` and `.codex`) and set `signInHosts` for their providers. The Codex profile pins the published upstream CLI 0.172.0 and its companion binaries by hash in `nix/packages/codex-cli.nix`, using its native app-server rather than the former npm ACP adapter. `docs/architecture/byo-subscription.md` is the design for `user` sign-in: what Anthropic and OpenAI permit, terminal and URL sign-in as the agent's own user, and an encrypted `HOME` whose key only the user's browser holds. Its build order says which parts exist.

#### `loft-agent`

The default agent: TypeScript on Node 24, built from `agent/` with pnpm and pinned in Nix. It runs the native `@earendil-works/pi-agent-core` SDK at the same version as pi-ai, with Loftbox-owned gateway model routing and permission hooks. `loft-agent acp` speaks ACP on stdio with `@agentclientprotocol/sdk` and has no network listener.

| Part | Implementation |
|---|---|
| Models | Each `LOFT_MODELS_FILE` entry becomes a pi-ai model with the gateway `baseUrl` and `LOFT_GATEWAY_KEY` as its API key, offered as the session's `model` config option. What an entry can do (reasoning, thinking levels, image input, wire quirks) is looked up in the pinned pi-ai by its provider, id and format, and an operator's `capabilities` on the entry win field by field. A model that reasons is asked to think at pi-ai's `medium` level, or the nearest level it supports, and a model that does not accept images is never sent one. pi-ai's settings are carried by name, so one that would name another model, a hosted tool or a server-side session is not. pi-ai handles each provider's wire format, streaming, tool-call encoding, prompt-cache markers, and thinking blocks carried across turns and models, so the model can change mid-session. pi-ai telemetry is off. |
| Loop | Pi's native agent runtime runs each task: streaming, schema validation, sequential tool execution, the tool-result cycle and cancellation belong to Pi. Loftbox supplies the entitled model, permission hooks, persistence and ACP event projection. There is no step or time limit by default, so long tasks run to the end; `LOFT_MAX_STEPS` in the agent's `env` sets one. A temporary provider failure (a network error, `408`, `409`, `425`, `429`, `5xx` or a stream that breaks before any text) is retried up to three times, waiting the provider's `Retry-After` when it is a minute or less and backing off from one second otherwise; a longer wait, or a failure after text was already shown, ends the turn. A gateway `400` or any of the gateway's own refusals, such as a budget error, or an account quota at the provider ends the turn with the error shown, not retried. The session and its history stay intact, so the next prompt (for example "continue") picks up where it stopped once the budget allows. |
| Context | The system prompt and compact, stable tool definitions come first, and history is append-only between compactions, so provider prompt caches keep hitting. Compaction summarizes older messages in one large step when the context, including tool results the model has not seen yet, nears the window. It runs between steps as well as between prompts, never separates a tool call from its result, and carries the current request over verbatim, so one long prompt can outlast the window. A workspace `AGENTS.md` is part of the system prompt. |
| Tools | `shell` (runs as `agent-loft` in the workspace, with an output cap and a per-command timeout the model chooses, with no default ceiling), `fs` (read/write/edit/search, confined to the workspace), and two local discovery tools, `mcp_list_tools` and `mcp_call_tool`, for the configured MCP servers (including the computer) and the built-in Office document tools. List/search returns at most 50 summaries with descriptions clipped to 240 characters; an exact server and tool lookup exposes its full definition. The inspected definition is remembered in SQLite for that task and fingerprint; a changed definition must be inspected again. A tool must be inspected before it can be executed, and its arguments are validated against that definition. Calls are resolved and approved by their actual server and tool identity, never by granting the gateway wrapper. Full connector schemas are not sent with each model request. The `computer` and `loft-office` server names are reserved. Reading a PNG, JPEG, GIF or WebP file returns the image, reading a PDF returns its text (`pdftotext`), and supported Office documents can be read as text or spreadsheet data. Other binary files are refused. A tool image the provider rejects is replaced by a note so the session goes on. A server that cannot be started is left out: the session opens with the others, the next prompt shows one failed *Connect to \<name\>* step, and the reason goes to the journal. An MCP result over 1 MiB of text or 4 MiB of content is refused as a tool error that tells the model to write it to a file, rather than truncated or forwarded. |
| Office tools | The built-in local `loft-office` catalog provides `make_docx` (Markdown to styled Word, with headings, tables and optional cover), `make_xlsx` (typed values, cached formulas, multiple sheets, frozen/filterable headers), `make_pptx` (named slide layouts, themes, local images and speaker notes), `read_sheet` (sheet names, bounded rows, cell values and formulas), and `inspect_pdf` (bounded page count and text). All document writes use workspace-relative paths with the matching extension, require the usual edit approval unless in auto mode, and create a new file unless `overwrite: true` is supplied. Generation inputs are limited to 2 MiB, Office files to 32 MiB, and archive/XML reading is bounded. Output is native editable OOXML, not HTML renamed to an Office extension; successful writes declare the file location in ACP. |
| Approval | A `mode` config option: `ask` (default; `shell`, `fs` writes, Office writes and non-read-only MCP tools go through `session/request_permission`) or `auto`. *Always allow* lasts for the live task (choices reset when the agent reattaches the connector snapshot) and covers the same shell command, saving files with `fs`, deleting the same `fs` path, or the same server/tool pair (including Office writes); *always deny* covers the whole shell, all `fs` writes, all `fs` deletes or the same server/tool pair. The takeover lock (§7.3) applies in both. |
| Storage | `node:sqlite` at `$HOME/agent.db`: sessions, messages (stored as pi-ai messages, so they replay to any model), tool calls and inspected MCP definition fingerprints. It advertises `loadSession` and `session/list`. Files stay in the workspace. |
| Usage | `usage_update` reports the tokens now in context against the window, which is what the UI's memory warning shows, and the session's cumulative cost from pi-ai. The gateway's metering is what counts against the budget. |

#### `loft-claude`

The Claude Code agent, optional and off unless the operator imports `examples/agents/claude.nix`. TypeScript on Node 24 in `claude/`: it drives the pinned `claude` binary through `@anthropic-ai/claude-agent-sdk` and speaks ACP on stdio to `loftd`, like every other agent. The build fails unless the SDK's `claudeCodeVersion` is the version of the packaged binary. How it uses the SDK follows T3 Code's Claude adapter (MIT).

| Part | Implementation |
|---|---|
| Process | One long-lived SDK query, and so one `claude` process group, per open task. It starts with the task, is released after two idle minutes with no background work, and starts again from the saved conversation on the next prompt. A conversation Claude Code no longer has starts over instead of failing. Closing a process kills everything it started. |
| Models | On `gateway` sign-in, the `anthropic-messages` entries of `LOFT_MODELS_FILE` under their configured names; with none, the task cannot start and says so. On `user` sign-in, the models the account reports. The model can change during a task. |
| Tools | Claude Code's own, minus `AskUserQuestion`, and on `gateway` sign-in minus `WebSearch` and `WebFetch` (P10). MCP servers from `session/new` are registered after start, so their settings never appear in process arguments; one that cannot start shows a failed *Connect to \<name\>* step on the next prompt. |
| Approval | A `mode` config option: ask before actions (default), accept file edits, plan first, run automatically, and, when the account's model supports it, let Claude decide. *Always allow* applies Claude Code's suggested rules for the task only and never writes a settings file. Approving a plan returns to asking before actions. |
| Stop | Interrupts the reply, then releases the process, so background commands stop too. A process that ignores the interrupt is closed after ten seconds. |
| Failures | A provider or gateway refusal ends the turn with its own text; a missing or expired `user` sign-in asks to sign in again. |
| Storage | Claude Code's own transcripts in the agent's `HOME`. It advertises `loadSession` and `session/list` for the workspace folder. |
| Usage | `usage_update` reports context use, and on `gateway` sign-in Claude Code's own cost estimate. The gateway's metering is what counts against the budget. |

#### `loft-codex`

The optional Codex agent, enabled by importing `examples/agents/codex.nix`. TypeScript on Node 24 in `codex/`, following the [T3 Code app-server integration](https://github.com/pingdotgg/t3code/tree/163c174803fdd44e17cd3cbc3d529d94ce28906a) (MIT). It speaks ACP on stdio and starts the unmodified, pinned Codex app-server inside the same agent unit and home. See [the adapter design](docs/architecture/codex.md).

| Part | Implementation |
|---|---|
| Process | One initialized, scoped app-server stdio connection per ACP connection. Control requests have a deadline; server requests run independently of the reader, and native notifications are projected in order. The connection is released when ACP closes or the app-server exits. |
| Models | Gateway mode exposes only `openai-responses` models in `LOFT_MODELS_FILE` under their configured names; native catalog capabilities enrich matching entries, never add entitlement. Personal mode uses the visible models Codex reports. The current model and supported reasoning effort can change through native thread settings. |
| Routing and tools | The gateway model provider points at the gateway, refers to its key by environment variable name and disables provider web search. Personal mode uses the native OpenAI provider. ACP stdio MCP servers are supplied as native thread configuration, not process arguments. |
| Approval | Native workspace access and read-only modes. Codex requests additional permissions through its normal approval API; command and file approvals become ACP permission cards, with task-scoped allow choices when the native request offers them. Unsupported permission or elicitation requests are declined. |
| Turns | Native thread IDs are ACP session IDs. `turn/start` acknowledges work; `turn/completed` settles it. Message/reasoning deltas, tool starts and completions, command output, plans and context usage are projected into ACP updates. Stop interrupts the active native turn. A provider refusal ends the turn; an unauthorized personal account asks for sign-in. |
| Storage | Codex's own thread history under the agent's `HOME`. `session/list` lists root threads in the configured workspace; `session/load` resumes and replays native turns (paginated history or legacy transcripts), without prompting. Existing Codex sessions use the same native IDs and home. |
| Account | On personal sign-in the adapter uses Codex's built-in device authorization, account read, rate-limit read, cancel and logout. It never reads or transfers credential files. The optional account extension carries only normalized state, email, plan, workspace and usage windows. Gateway mode offers none of these personal account actions. |

### 7.5 Workspace UI

`web/workspace` is one interface for every agent. `createLiveLoftd` in `web/workspace/src/live.ts` binds the real clients, and `web/shared/src/api/acp-socket.ts` opens `/acp/ws` and exchanges these JSON messages with `loftd`:

| Direction | Messages |
|---|---|
| UI → `loftd` | `sessions.list`, `session.new {agent, title, requestId}`, `session.attach {id, requestId, batchReplay?}`, `prompt {id, content, requestId}`, `cancel {id}`, `permission {id, requestId, optionId}`, `config {id, configId, value, requestId}`, `authenticate {agent, methodId}`, `account.refresh`/ `account.logout`/ `account.cancel {agent}`, `elicitation {requestId, action}`, `vault.create`/`vault.unlock`/`vault.reset {agent, key}` |
| `loftd` → UI | `agents {defaultAgent, agents[]}`, `sessions {sessions[]}`, `session {id, session, configOptions, modes, models, busy, pendingPermission, requestId, replay}`, `session.summary {id, summary}`, `replay.batch {events[]}`, `replay.done {id, requestId}`, `update {id, update, replay, at}`, `permission {id, requestId, toolCall, options, replay, at}`, `permission.resolved {id, requestId, outcome, summary, replay, at}`, `turn {id, status, stopReason, error, busy, requestId, replay, summary}`, `config.result {id, requestId, configOptions}`, `authenticated {agent, methodId, ok}`, `account.result {agent, operation, ok, message?}`, `elicitation {agent, requestId, message, url, accepted}`, `elicitation.done {agent, requestId}`, `vault {agent, ok, code}`, `error {id, agent, operation, requestId, code, message}` |

`agents` is the first frame after the socket opens. `session` answers `session.new` and `session.attach`, with the request id echoed. A socket attaches to one session at a time. An attach is followed by the replayed log, including historical turn and approval outcomes, then any still-pending permissions and `replay.done`. Replay walks the saved snapshot in bounded writer batches, ahead of live events, so a long history does not overflow the live-event queue. The workspace requests `batchReplay: true` to receive up to 64 historical events in a `replay.batch` frame. It also accepts individual events. Clients that omit the flag receive individual frames. A newer attach supersedes any unfinished replay on that socket. The UI clears the timeline before the replay so each event appears once. Historical turn records never dispatch another prompt. Reconnect lists the sessions again and reattaches the open task; it does not repeat unacknowledged actions. Session summaries and live turn outcomes also update the task rail for background sessions. Each summary carries `busy` and, while an approval blocks the agent, `pendingPermission {requestId, title}`. The rail ranks the task under **Needs you**, and the approval is resolved across tabs. `turn.status` is `started`, `finished`, `cancelled` or `error`, with `busy` indicating a running prompt. Request failures are distinguished from turn outcomes; a rejected configuration change restores the confirmed option and does not complete the turn or release queued messages. `update` carries ACP's own content types (message and thought chunks, tool calls with diffs and terminal output, plans, config options, usage). Its types come from `@agentclientprotocol/sdk`. A new session picks its agent, defaulting to `defaultAgent`.

For an account-management-capable agent on personal sign-in, `agents[]` additionally carries `accountManagement` and a sanitized `providerAccount` snapshot. It is read independently of task discovery and updated by the agent's account notifications and explicit refreshes. Account actions are available only inside that agent's user-sign-in policy and open vault. Disconnect requires an idle agent, calls its own logout, closes its connection and clears sign-in state in every tab; it does not reset the encrypted home or delete saved tasks. Cancel stops the provider's pending login.

The Working, Recent and Settled task lists initially show 30 matches each, plus the active task if it falls outside that page. **Show more tasks** reveals the next 30. Sidebar search covers the full history.

Before the first message, the composer's model picker offers the enabled ACP agents when there is more than one. Settings saves a default agent for new tasks in this browser. A draft can override it, and an unavailable preference falls back to the workspace default. Tab and Shift+Tab move focus normally; approval mode changes only through the explicit picker. Starter suggestions appear on an empty draft and never replace typed instructions. After the task starts, the model picker is the session's `model` config option, so it offers exactly what the agent advertises and sends back the option's value. `loft-agent` offers each Loft model under the admin's display name with its one-line description, falling back to the id, so the picker shows a name and the id only when no name is set; an agent that advertises its own models keeps its own names, and `loftd` and the picker do not rename them. An advertised `thought_level` select appears beside the model picker; it uses the agent's own supported reasoning choices.

The UI reads the rest of the guest directly: `/status` for readiness, account, agents, desktop control and disk; `/files/*` for directory browsing and downloads, with uploads landing in the folder being viewed and missing parent directories created by `loftd`; `/preview/*` for bounded media previews; `/desktop/` for the noVNC viewer; and `/terminal/ws` for a shell, which also covers agents without ACP. File changes are picked up by polling the directory being viewed, or a preview's parent directory. Directory responses carry an ETag derived from the returned entries. When the listing is unchanged, a conditional poll receives HTTP 304 with an empty body. The Files pane shows 40 entries at a time in each group. **Show more files** reveals the next 40, and the folder filter searches all names in that directory. Highlighted files and the keyboard-focused row stay visible on refresh. File rows open across their primary surface, retain focus when another file appears, and keep deletion confirmation below the file identity. Text previews and terminal output are bounded. File downloads remain attachments, while HTML previews are sandboxed and media previews use explicitly typed responses. Office files open as script-free content previews with a note that formatting, images and editing belong to the original file; the file tab keeps the usual download, full-screen and Ask to revise actions. A successful edit by `loft-agent`, including generated Office documents, carries its saved paths; the UI converts workspace paths to relative file names and encodes each path segment in attachments. File uploads do not overwrite an existing file without confirmation; composer attachments instead receive another available name. The composer keeps its draft if an upload fails or if a task hasn't accepted its first prompt. Completing an upload after switching tasks adds it to the original draft and does not send into the new task.

Drafts, the open task/view, settled tasks, preferred agent are persisted only in the verified tenant's browser storage namespace. Until the account is known drafts are kept in memory. Unscoped browser records are not restored. A changed or expired account stops the current interface and requires a fresh sign-in. Failed status requests offer retry. The desktop and terminal are opened on demand; the terminal session survives tab and responsive layout changes, and a disconnected terminal keeps typed input until the user reconnects. Watching the desktop does not wake it; **Take control** requests activation first. The desktop control lock is exclusive: a second `?control=1` socket is refused with close code `1013` while the holder's socket answers, and `/status`'s `desktop.control` is that lock rather than a count of viewers. Every viewer loftd opens reaches Xvnc, so a second read-only tab watches while another holds the lock, and the lock is released when the holder's socket closes or stops answering (a silent controller is revoked after the pong wait). The pane keeps one viewer: taking control reloads its iframe with `?control=1` rather than opening a second connection. A tab's pane shows its own viewer's state, not that lock: `/desktop/` reports `held`, `refused` or `watching` to the workspace over `postMessage`, so a tab the lock turned away shows **Take control** and never the hand-back bar that another tab's lock would imply.

**Available tools** is a center-pane tab opened from the sidebar under **Search tasks**, or from **Browse available tools** in the composer's **Skills and connectors** menu. It lists only admin-configured connectors and the active agent's skills (ACP `available_commands`). Search filters these lists. Choosing a connector or skill fills the composer for review and never sends a prompt. Configured connectors are also offered directly in the composer menu; there is no static website catalog or pinning step. Websites remain accessible through the desktop browser, subject to egress policy.

The former Routines UI and HTTP API are removed. Existing `routines.json` files in tenant session directories are left untouched for operator recovery; they are not read or executed. Legacy app pins in browser storage are ignored. A saved Routines view falls back to the task view when restored.

Operators configure stdio MCP servers with `services.loftbox.guest.connectors.<name>` on the host. Set `command` to an absolute guest executable and optionally set `args` and a public HTTPS `loginUrl`. Keep credentials out of Nix. Each agent runs the connector under its guest identity and egress policy. Use distinct tool names across servers. The operator or user handles authentication through the connector. Available tools reads configured names from `/status` and shows an optional sign-in link. Listing a connector does not imply that it is authenticated. Selecting it prepares a connector prompt.

**Settings**, a center-pane tab opened from the gear in the sidebar footer, opens with **Account**: the name and email from the slot's `identity.json`, and **Sign out**, which posts `/_loftbox/logout` and ends both the workspace and the portal session. The form stays mounted while the browser submits, then returns to the portal’s signed-out page. The guest cannot read the portal's cookie, so `loftd` carries these fields in `/status`; a guest that reports no account renders Settings without that section. Agent accounts live in the same view. Its **Agent accounts** section lists every agent on `user` sign-in with its label, its state (Not signed in · Signing in… · Signed in) and its own methods, minus gateway and API-key methods and minus a browser-callback method when a device-code one is offered. A terminal method opens a small sign-in terminal at `/auth/<agent>/terminal`; a device-code method shows the provider's link and code, and an accepted sign-in that is still waiting resumes its status after reconnect; a browser without the vault key offers **Sign in again**. Gateway agents are not listed, because they use the workspace's key. When the active agent is on `user` sign-in and `needsSignIn`, the task view shows one line above the conversation, **Sign in to \<Agent\> to continue**, whose **Sign in** action opens Settings with that agent in view. A task started before sign-in starts again once sign-in succeeds. An agent on `user` sign-in keeps its `HOME`, and so the provider's credential, in an encrypted volume whose key only the user's browser holds (`docs/architecture/byo-subscription.md`, "The vault"): the UI creates or unlocks it from the `agents` frame without asking, and when this browser doesn't hold the key **Sign in again** resets it. Confirming the reset replaces the volume: this browser gets a new key, the agent signs in again from scratch, the agent's own conversation history is deleted, and other browsers are signed out. Loftbox's recorded task logs remain.

In **Settings → Agent accounts**, Codex's **Continue with ChatGPT** shows the provider's device link and code, keeps the code visible after the link opens, and supports cancellation until the provider confirms completion. A connected Codex row shows the account email, workspace and plan when reported, percentage-used meters for actual subscription windows, local reset times and the last check. Usage failure is distinct from sign-out; absent limits never render as zero. **Refresh usage**, **Manage subscription** (opens ChatGPT), and confirmed **Disconnect** operate on that provider account, not the Loftbox sign-in. Disconnect is disabled during a running task and keeps task history. Other agents retain their existing terminal/URL sign-in and vault recovery flow.

## 8. Monitoring

Two services expose Prometheus `/metrics`, on loopback only: the gateway on its control listener (requests, tokens, cost and latency per model, refusals by reason, budget and spend per tenant) and the portal on `127.0.0.1:8090` (slots by state, total wake time, VM failures, wakes held back for memory). The egress proxy writes every decision to its audit log and has no metrics endpoint.

`retentionDays` (default 30) covers the egress audit log and the gateway request log. Expired portal sessions, entry codes and session links are pruned hourly. VM lifecycle events go to the portal's journal.

## 9. State and secrets

```
/etc/loftbox/secrets/          0700 root
  oidc-<provider>              client secrets             (supplied)
  provider-<name>              model provider keys        (supplied)
  gateway-admin.token          portal → gateway control   (generated)
  egress-policy.token          egress proxy → gateway, read-only (generated)
  egress-identity.key          signs per-agent egress tokens (generated)
/var/lib/loftbox/
  portal.db                    tenants and sessions
  gateway/gateway.db           keys, spend and the request log
  egress/audit.jsonl*
  tenants/<T>/state.img        guest /var/lib/loft
  slots/<n>/config/            2770 loftbox-portal:loftbox-slot-<n>, empty while unbound
                               identity.json models.json agents.json gateway.env loftd.key
  slots/<n>/policy.json        tenant and agent policy for the egress proxy; no tokens
  slots/<n>/state.img          symlink to the tenant's volume
```

`loftbox deploy` uploads the secrets named in `loftbox.yaml` (§11). Generated secrets are created by `loftbox-secrets.service` only when they're missing, so deleting one rotates it. An OIDC client secret can instead come from any file, through `clientSecretFile` (a sops-nix or agenix path), and the TLS certificate from `tls.certFile` and `tls.keyFile`. A client secret path in the Nix store is an evaluation error. Provider keys are always `provider-<name>` in the secrets directory, handed to the gateway through `LoadCredential`.

## 10. Configuration

`loftbox.yaml` (§11) covers the common settings. Everything is also a NixOS option: one module, `loftbox.nixosModules.host`, with options under `services.loftbox`. Addresses, ports, MACs and TAP names are derived from the slot index and can't be set.

```nix
services.loftbox = {
  enable = true;
  publicUrl = "https://loft.example.com";
  workspaceUrl = "https://ws.loft.example.com";
  tls.acme.email = "ops@example.com";

  oidc.providers.google = {
    preset = "google";
    clientId = "1234.apps.googleusercontent.com";
    allowDomains = [ "example.com" ];
  };

  capacity = 4;                         # workspaces running at once
  idleTimeout = "30m";
  retentionDays = 30;

  guest = {
    memMiB = 6144; vcpu = 2; stateMiB = 20480; overheadMiB = 256;
    packages = with pkgs; [ git curl python3 ripgrep jq ];
    computer.allow = [ "observe" "input" ];
    agents.loft.signIn = "gateway";     # claude and codex come from nixosModules.agents
    defaultAgent = "loft";
    connectors.example = {              # stdio MCP server (§7.5)
      command = "/run/current-system/sw/bin/example-mcp";
      args = [ ];
      loginUrl = null;
    };
  };

  gateway = {
    providers = [ "openai" "anthropic" ];
    defaultModels = [ "gpt-6.2-sol" "claude-sonnet-5-5" ];
    defaultBudgetUsd = 10;
    budgetReset = "monthly";            # daily, weekly, monthly or never
    rpm = 60;
  };

  egress = {
    mode = "denylist";                  # or allowlist
    rules = [ { host = "*.example.net"; action = "deny"; } ];
  };
};
```

The SSH target profile adds `deploy.disk`, `deploy.sshKeys` and `deploy.sshAllowFrom` (§11). The dev host's Dex and stub provider are not options: `cmd/loftdev/fixtures.nix` injects them into the dev configuration through the host module's `fixtures` argument.

## 11. Deployment

Loftbox deploys to one x86_64 Linux machine with KVM that the operator can reach as root over SSH: a dedicated server, a homelab box, or a cloud instance the operator created themselves. The deployment is one file, in the spirit of a compose file:

```yaml
host: root@203.0.113.10
domain: loft.example.com            # workspaces at ws.loft.example.com
email: ops@example.com
disk: /dev/disk/by-id/nvme-...
ssh: { keys: [~/.ssh/id_ed25519.pub], allow: [198.51.100.0/24] }
sign_in:
  google: { client_id: ..., client_secret: ${GOOGLE_CLIENT_SECRET}, allow_domains: [example.com] }
models:
  providers: { anthropic: ${ANTHROPIC_API_KEY} }
  default: [claude-sonnet-4-5]
  budget_usd: 10
agents:
  claude: { sign_in: user }
  codex: { sign_in: user }
workspaces: { max_running: 4, memory_mib: 6144, cpus: 2 }
egress: { mode: denylist, rules: [] }
nix_modules: [./extra.nix]          # anything else, as plain NixOS modules
```

```
loftbox init      # writes a commented loftbox.yaml
loftbox deploy    # installs or updates the host
loftbox rollback  # previous generation
```

| | |
|---|---|
| KVM | native `/dev/kvm` |
| Data disk | `disk`, named by `/dev/disk/by-id` |
| Secrets | `${VAR}` in the file, read from the environment or a `.env` file next to it; uploaded over SSH into `/etc/loftbox/secrets/` |
| Backups | the operator's responsibility |

1. **`init`** writes a commented `loftbox.yaml`.
2. **`deploy`** validates the file, renders `.loftbox/<name>/` next to it (a `flake.nix` that imports the host module, the SSH target, the chosen agent modules and any `nix_modules`, plus `loftbox.json` with the options), and installs. Secrets never enter the rendered files, git or the Nix store. On first run it kexecs the target into a pinned NixOS installer with nixos-anywhere, partitions with disko (never reformatting a disk labelled `loftbox-data` without `-force -reason`), copies the secrets in, installs and reboots. Later runs upload the secrets and run `nixos-rebuild switch` against the target. It finishes when `/healthz` answers over TLS on the portal origin and `/_loftbox/enter` answers over TLS on the workspace origin. Run from a loftbox checkout it deploys that checkout; elsewhere it deploys `source:` (default `github:hluaguo/loftbox`).

TLS uses ACME HTTP-01 by default, or `tls.certFile`/`tls.keyFile`.

## 12. Repository

```
flake.nix
nix/modules/host/       services.loftbox options and host wiring
nix/modules/guest/      guest image
nix/modules/targets/    common, ssh and dev-vm profiles, disko layout
nix/modules/*.nix       agent, connector and slot definitions shared by host and guest
nix/packages/           packages the flake builds, loft-claude and the pinned Codex CLI
cmd/loftbox/            host services and operator deployment commands
cmd/loftd/              guest binary
cmd/loftdev/            local development tooling and the dev host's fixtures
internal/host/          portal (embeds the portal app), egressproxy, slotvm (QEMU arguments)
internal/guest/         loftd (embeds the workspace app and the desktop viewer; holds the Cua gate), acp, mcpsrv, pty, setup, vault
internal/shared/        addr, clock, confined, httpx, metrics, reporoot, secret, tenant
gateway/                headless pass-through proxy, governance, prices.json (generated from pi-ai)
agent/                  loft-agent (TypeScript on pi-ai; ACP over stdio)
claude/                 loft-claude (TypeScript on the Claude Agent SDK; ACP over stdio)
codex/                  loft-codex (TypeScript on Codex app-server; ACP over stdio)
web/                    shared (design system, API clients), the workspace, portal and desktop apps
examples/               dev, google and entra hosts
nix/modules/agents/     Claude Code and Codex agent modules
```

## 13. Lint

`loftdev lint` runs `gofmt -l`, `go vet ./...` and `tsc` for `agent/`, `claude/`, `codex/`, `web/portal`, `web/workspace` and `web/desktop`. `--only go` or `--only web` runs one half.

## 14. Verification

`loftdev check` runs lint, `go test ./...`, and the Node test suites of the agents and the Vitest suites of the web apps. `loftdev check --nix` adds `nix flake check`, which builds every package (each runs its own tests) and evaluates the example host configurations. Guest-only Go tests (pty, Unix sockets) need Linux.

Changes that touch the guest or the host wiring are checked by booting the dev host: `loftdev up`, sign in as `alice@loftbox.test`, and use the workspace.
