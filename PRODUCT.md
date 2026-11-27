# Loftbox

Loftbox is a Nix flake for running multi-tenant AI agent workspaces on one KVM host. Users sign in through an OIDC provider and each gets their own virtual machine, with an agent, a desktop the agent can drive, and a workspace that persists between sessions. Model traffic goes through one gateway that holds the provider keys and enforces per-user budgets. The host, the guest image, the gateway and the UIs are built from one flake and configured through one NixOS module.

Loftbox deploys to any x86_64 Linux machine with KVM reachable over SSH, using `loftdev init` and `loftdev deploy` (§11).

## 1. Properties

| # | Property | Enforced by |
|---|---|---|
| P1 | One tenant per VM at a time. A guest boots with exactly one tenant's volume and config, and everything writable outside that volume is tmpfs, so nothing carries over when a slot is reused. | slot binding (§4), guest image (§7) |
| P2 | No provider credential enters a guest. A guest holds only its own gateway key. | key delivery (§6) |
| P3 | The portal is the only user-facing service. Everything else binds `127.0.0.1` or a TAP host address. | listeners (§2), host nftables (§5) |
| P4 | Guests can't reach each other, the host's loopback, the LAN, or cloud metadata. | host nftables, SLiRP `restrict=on` (§5) |
| P5 | A guest's only way out is the gateway's `/v1` and the egress proxy. Guests have no DNS server. | host nftables `forward` drop, guest `/etc/hosts` (§5) |
| P6 | Tenant identity is `(issuer, sub)`, never email. | portal (§3) |
| P7 | Secrets never go in `/nix/store`. | file layout (§9) |
| P8 | Tenant content is served only from the workspace origin, never from the portal origin that hosts `/admin`. | Caddy sites (§5.4) |
| P9 | Guest RAM is never exactly 2048 MiB (QEMU `microvm` hangs), and TAP names are at most 15 characters. | Nix assertions |
| P10 | A provider never fetches or executes anything for a guest. Requests carrying provider-hosted tools (web search, web fetch, code execution, file search, remote MCP) are refused. | gateway request checks (§6) |

## 2. Components

```
                    Browser
          portal origin │      │ workspace origin
                        │      │ HTTPS :443
                 ┌──────▼──────▼──┐        ┌──────────────┐
                 │ Caddy          │◄──────►│ OIDC IdP     │
                 └──────┬─────────┘        └──────────────┘
                        │portal + /admin + forward_auth
                 ┌──────▼──────┐   internal :3000  ┌────────────────────────┐
                 │ portal      │◄─────────────────►│ gateway (headless)     │──► providers
                 │ :8090       │                   │ control 127.0.0.1:3000 │    (keys on host)
                 └──────┬──────┘                   │ inference TAP .1:80    │
              systemctl │                          └────────▲───────────────┘
          microvm@slot-N│                                   │ /v1        ┌──────────────┐
                        │                                   │            │ egress proxy │──► internet
                        │                                   │            │ TAP .1:3128  │
                        │                                   │            └──────▲───────┘
                    ┌───▼───────────────────────────────────┴───────────────────┴───┐
                    │ guest · slot N · tenant T                                     │
                    │  loftd :3080         UI proxy, desktop, gate                  │
                    │  loft-agent :3081    loopback, loftd only                     │
                    │  cua-computer-server :8000 (loopback)                         │
                    │  Xvnc :1 · openbox · Chromium                                 │
                    └───────────────────────────────────────────────────────────────┘
```

| Component | Binary | Listens | Role |
|---|---|---|---|
| Caddy | `caddy` | `:443`, `:80` (ACME + redirect) | TLS, header stripping, `forward_auth`, routing |
| portal | `loftbox portal` | `127.0.0.1:8090` | OIDC sign-in, sessions, `/admin` UI, tenant registry, slot binding, VM lifecycle, idle stop |
| gateway | `loftbox gateway` | control `127.0.0.1:3000`; inference on each TAP host IP `:80` | Pass-through `/v1` proxy for each provider's native format, virtual keys, budgets, pricing, request log |
| egress proxy | `loftbox egress-proxy` | each TAP host IP `:3128` | HTTP/CONNECT proxy with domain policy and audit |
| loftd | `loftd` (guest) | `10.0.2.15:3080` | The only inbound listener in the guest |
| agent | `loft-agent` (guest, Node 24) | `127.0.0.1:3081` | Default agent runtime (§7.4) |

The gateway is headless: its inference listener serves the provider API paths only (§6), and its loopback control listener (`127.0.0.1:3000`) is called only by the portal (`gateway-admin.token`) and the egress proxy (`egress-policy.token`, read-only).

### 2.1 Tech stack

| Layer | Technology |
|---|---|
| Host services | Go, one static binary `loftbox` (portal, gateway, egress proxy, secrets) |
| Guest services | Go, a separate static binary `loftd`, so the guest image carries no host or gateway code |
| Agent runtime | TypeScript on Node 24, `loft-agent`, built on [`@earendil-works/pi-ai`](https://www.npmjs.com/package/@earendil-works/pi-ai) for every provider wire format |
| Gateway | Go, first-party pass-through proxy (`gateway/`) linked into `loftbox` |
| Web UIs | SolidJS 2, [UI SDK](https://ui-sdk.dev/docs) (`@ui-sdk/solid`) for behaviour and accessibility, Tailwind CSS styled only through the Loftbox design system in `web/shared`, TypeScript. Each app is a Vite single-page app built in its own Nix derivation. Host and `loftd` apps are embedded with `go:embed`; `web/workspace` is served by `loft-agent`. |
| Web tests | Vitest: happy-dom for component tests, browser mode (headless Chromium) for popups, focus and layout |
| Build | Nix flake: `buildGoModule`, pnpm 12 with fixed-output deps for the web apps and the agent, NixOS modules for host and guest |
| Storage | SQLite (`modernc.org/sqlite` in Go, `node:sqlite` in the agent) |
| Lint | `loftbox-vet` (Go) and `loft-oxlint` (web and agent), run before every test and build (§13) |

| App | Served by | Served at |
|---|---|---|
| `web/portal` | `loftbox portal` | sign-in, wake and signed-out pages on the portal origin |
| `web/admin` | `loftbox portal` | `/admin/*` on the portal origin |
| `web/desktop` | `loftd` | `/desktop/` on the workspace origin (noVNC viewer) |
| `web/workspace` | `loft-agent` | `/` on the workspace origin |
| `web/shared` | (library) | the Loftbox design system (Tailwind theme tokens and components built on UI SDK), API clients, noVNC wrapper |

Provider wire formats are pi-ai's job: Loftbox writes no provider adapters, and upgrading provider support means bumping the pinned pi-ai version. The host runs only Go plus third-party processes (Caddy). The guest runs `loftd` (Go), `loft-agent` (Node), and third-party `cua-computer-server` (Python, pinned in Nix), Xvnc, openbox and Chromium. The repo has no Python service code and no shell scripts. Dev and ops tooling is `loftdev` (`cmd/loftdev`), which is kept out of the production binaries:

| Command | Does |
|---|---|
| `loftdev lint` | §13.1 |
| `loftdev check` / `check host` | §14 |
| `loftdev up` / `down` / `status` / `ssh <cmd>` | dev host VM lifecycle |
| `loftdev web <app>` | Vite dev server for one `web/` app against a local backend and the stub provider |
| `loftdev init` / `deploy` / `rollback` | deployment (§11) |
| `loftdev secrets set <name>` | store a deployment secret (§11) |

## 3. Identity

### 3.1 Sign-in

Browser → `/login?provider=<name>` → portal sets a state cookie, nonce and PKCE (S256) verifier → IdP → `/callback` → portal verifies the ID token (signature, `iss`, `aud`, `exp`, `nonce`) → admission → tenant upsert → `loftbox_session` cookie on the portal origin → redirect to the workspace origin (§3.4).

| Preset | Issuer | Admission inputs | Admin from |
|---|---|---|---|
| `google` | `https://accounts.google.com` | `hd`, `email` with `email_verified` | `admins` (emails) |
| `microsoft` | `https://login.microsoftonline.com/<tenantId>/v2.0` | `tid` (must equal `tenantId`), `groups` or `roles`. Email is never used for admission. | `adminRole` app role (default `loftbox.admin`) |
| `generic` | any discovery URL | `email` with `email_verified`, `groupsClaim` (default `groups`) | `adminGroups` |
| `dex` | built in, dev only | static users | static admin |

### 3.2 Tenants and admission

- `tenant_id = "t_" + lower(base32(sha256(issuer + "\x00" + sub)))[0:16]`. Email and name are display attributes, refreshed on each sign-in.
- One person signing in through two providers gets two tenants. Loftbox doesn't link accounts.
- Admission per provider: `denyEmails`, then any of `allowEmails`, `allowDomains`, `allowGroups`. A provider with no allow rule admits nobody.
- Roles (`user`, `admin`) are recomputed from claims at every sign-in. Admins can also own a workspace.
- The first admitted sign-in creates the tenant, its gateway key (with the default budget) and `/var/lib/loftbox/tenants/<T>/`.

### 3.3 Sessions

- `loftbox_session` is an opaque 256-bit id (`HttpOnly; Secure; SameSite=Lax`) that expires 8 h after sign-in. Admission is rechecked at every sign-in. Loftbox stores no refresh tokens, so a user removed at the IdP loses access when their session expires.
- **Admin suspend** takes effect at once: the VM stops, the gateway key is disabled, sessions are deleted and sign-in is refused. Resume reverses it. Data is kept until an admin deletes the tenant.

### 3.4 Workspace origin

Tenant content lives on `workspaceUrl` (for example `https://ws.loft.example.com`), which is a different origin from `publicUrl`. After sign-in, the portal redirects to `<workspaceUrl>/_loftbox/enter?code=<c>`, where the code is single-use and valid for 60 s. The portal redeems it and sets `loftbox_ws` on the workspace origin. Every other workspace request goes through `forward_auth` to the portal, which resolves the cookie to the tenant and returns the backend. An admin's portal cookie never reaches tenant content.

## 4. Tenancy and VMs

### 4.1 Slots

microvm.nix declares VMs at build time, and users appear at runtime. Loftbox declares `capacity` identical **slots** and binds tenants to them at runtime.

| Per slot *n* (0-based) | Value |
|---|---|
| unit | `microvm@slot-<n>` |
| TAP | `loft-s<n>`, created by networkd at host boot, host address `10.77.<n+1>.1/24` |
| guest address | `10.77.<n+1>.2/24`, static, derived from `loft.slot=<n>` on the kernel cmdline |
| hostfwd | `127.0.0.1:<13080+n>` → `10.0.2.15:3080` |
| volume | `/var/lib/loftbox/slots/<n>/state.img` → symlink to the tenant's image |
| config share | `/var/lib/loftbox/slots/<n>/config` → symlink, 9p read-only at `/etc/loft` |

**Bind** (under one portal-wide lock, so a tenant is never bound twice):

1. Pick a free slot whose unit is inactive.
2. Point `state.img` at `/var/lib/loftbox/tenants/<T>/state.img` (sparse ext4, created on first bind) and `config` at `tenants/<T>/config`.
3. Write `identity.json`, `gateway.env`, `loftd.key` and `models.json` into the config share.
4. Record the binding and start the unit.

**Release** happens after the unit stops: both symlinks are removed and the slot is freed. When the portal starts, it rebuilds slot state from the symlinks and the systemd unit states, and it releases any slot whose unit is inactive. The portal manages units through a polkit rule scoped to `microvm@slot-*`.

When every slot is busy, the wake page polls until one frees up. Adding users never needs a rebuild. Changing the guest image or `capacity` does.

### 4.2 VM lifecycle

```
 stopped ──open workspace──► queued ──slot free──► starting ──loftd ready──► running
    ▲                                                  │                       │
    │                                                  └──timeout──► failed    │
    └───────────────────── idle or admin stop ◄────────────────────────────────┘
```

- **Ready:** the portal polls `loftd /status` until `ready=true`. After 120 s the VM is `failed`: the unit is stopped and the slot released.
- **Idle:** the VM stops after `idleTimeout` (default `30m`) with no user actions (mutating HTTP requests or active `/desktop/ws` input; open SSE streams and status polls don't count) **and** `busy=false`. An agent mid-task keeps its VM, while an idle browser tab doesn't.
- **Updates:** slot units don't restart when the closure changes. A running guest keeps its image and picks up the new one on its next start.

### 4.3 Resources

| Option | Default |
|---|---|
| `guest.memMiB` | `6144` (the assertion rejects `2048`) |
| `guest.vcpu` | `2` |
| `guest.stateMiB` | `20480` |
| `capacity` | `floor((hostMemMiB − hostReserveMiB) / guest.memMiB)` |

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
         iifname <slirp> ip saddr 10.0.2.2 tcp dport 3080 accept
output:  policy drop
         ct state established,related accept
         oif lo tcp dport { 3081, 8000 } meta skuid != loftd drop
         oif lo accept
         ip daddr 10.77.<n+1>.1 tcp dport { 80, 3128 } accept
```

Only `loftd` can reach the agent UI and the Cua server. The agent reaches Cua only through `loftd`'s gated port `8001`. Xvnc runs with `-nolisten tcp` and an Xauthority file owned by `computer`, so the agent can't open the display. The guest firewall is defense in depth. The host firewall is authoritative.

### 5.3 Host firewall

```
input   iifname "loft-s*":  tcp { 80, 3128 } to that TAP's own host IP accept; drop the rest
forward iifname "loft-s*" drop;  oifname "loft-s*" drop
input   uplink:             tcp { 80, 443 } (+ 22 from deploy.sshAllowFrom)
```

The internal ports (`8090`, `3000`, `13080+n`, metrics) bind `127.0.0.1`. The egress proxy resolves each hostname itself and refuses upstream addresses in RFC 1918, `100.64.0.0/10`, `169.254.0.0/16`, loopback and the host's own addresses.

### 5.4 Caddy

| Site | Match | Handling |
|---|---|---|
| both | all | strip `X-Loftbox-*` from the client request |
| `publicUrl` | all (`/login*`, `/callback`, `/logout`, `/wake`, `/healthz`, `/admin*`, `/api/*`, `/`) | → portal (`127.0.0.1:8090`; `/` redirects to the workspace origin) |
| `workspaceUrl` | `/_loftbox/*` | → portal |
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
  - no provider-hosted tool (P10): `tools[].type` must be a plain function tool, and Anthropic `mcp_servers` is refused;
  - on `/v1/responses`, `store` is forced to `false` and `previous_response_id` is refused, so nothing is stored at the provider or shared across tenants;
  - `service_tier` is removed;
  - the client's `Authorization` and `x-api-key` are replaced with the provider key, and only `content-type`, `accept`, `anthropic-version` and `anthropic-beta` are forwarded.
- **Usage metering** is done by the gateway, never trusted from the client: the final usage chunk on `/v1/chat/completions` (the gateway adds `stream_options.include_usage` when it's absent and drops the extra chunk from the client stream), `response.completed` on `/v1/responses`, and `message_start` + `message_delta` on `/v1/messages`, including cache read and write tokens.
- **Pricing:** `gateway/prices.json` is generated at build time from the model catalog in the same pinned pi-ai version the agent uses, with `input`, `output`, `cache_read` and `cache_write` rates. Admins can override or add prices in `gateway.db`. A model without a price can't be entitled.
- **Virtual keys:** one per tenant (`loft-<T>`), with `allowed_models`, a USD budget with a reset period, and rate limits. Budgets are checked before each request, so overshoot is limited to requests already in flight.
- **Request log:** `{id, ts, tenant, model, provider, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, cost_usd, latency_ms, status}` in `gateway.db`. Request and response bodies are never stored.
- **Key delivery:** at bind, the portal writes `LOFT_GATEWAY_KEY` to `gateway.env`, and writes `models.json` from the control API: each entitled model with its pi-ai `api`, its gateway `baseUrl`, context window and max output tokens. Model changes apply on the next bind.
- **Auth:** `Authorization: Bearer` or `x-api-key` on the TAP inference listener. On the loopback control listener (`127.0.0.1:3000`), `gateway-admin.token` grants full control and `egress-policy.token` only reads egress policy.

The admin UI (`web/admin`) is embedded in and served by the portal at `/admin/*`, gated on the portal's own admin session cookie. The portal calls the gateway's loopback control API for key, budget, pricing, request-log and egress operations:

| Admin page (`web/admin`) | Contents |
|---|---|
| Tenants | name, provider, VM state, slot, last seen, spend/budget; suspend, resume, stop, delete |
| Models & budgets | provider models, pricing overrides, entitled models, default budget, per-tenant overrides |
| Egress | mode and rules, served to the egress proxy on loopback |
| Activity | request log, egress audit, VM events |

Policies edited in the admin UI are runtime state in `gateway.db`. Nix options set their initial values only.

### 6.1 Egress proxy

- **Modes:** `denylist` (default; model provider API hosts are denied so the gateway can't be bypassed) or `allowlist`. Rules are `{host, action}`, matching exact hosts or `*.` wildcards.
- **CONNECT:** the host is checked against policy, then the TLS ClientHello SNI must equal it. IP-literal targets are denied unless allowed explicitly. Chromium's ECH is turned off by policy so the SNI is visible.
- **Audit:** one JSONL line per decision, `{ts, tenant, method, host, port, action, bytes_up, bytes_down}`, in `/var/lib/loftbox/egress/audit.jsonl`.

## 7. Guest

### 7.1 Image

One NixOS closure is shared by every slot. The root is read-only erofs, `/var/lib/loft` is the tenant volume, `/etc/loft` is the read-only config share, and every other writable path (`/tmp`, `/var/log`, `/run`) is tmpfs.

| Unit | User | Role |
|---|---|---|
| `loft-setup` | root | reads `/etc/loft`, writes `/run/loft/agent.env` (0600), `/run/loft/models.json` (readable by `loft`) and `/etc/hosts`, creates workspace dirs |
| `loftd` | `loftd` | inbound listener, desktop WebSocket, computer-use gate, files, status |
| `loft-desktop` | `computer` | `Xvnc :1 -nolisten tcp -rfbunixpath /run/loft/vnc.sock` + openbox + Chromium |
| `loft-computer-cua` | `computer` | `cua-computer-server` on `127.0.0.1:8000` |
| `loft-agent` | `loft` | agent runtime |

The agent and desktop users share `/var/lib/loft/workspace` through the `loftws` group (`2770`, setgid), so files Chromium downloads are visible to the agent. `guest.packages` (default `git curl python3 ripgrep jq`) are added to both `environment.systemPackages` and the agent unit's `path`, because systemd's `path` replaces `PATH`.

### 7.2 `loftd`

| Path | Behaviour |
|---|---|
| `/` and everything else | reverse proxy → agent `127.0.0.1:3081` |
| `/desktop/` | noVNC viewer; `/desktop/ws` ↔ `/run/loft/vnc.sock`. `?control=1` takes control of the desktop. |
| `/files/*` | `GET` (always `Content-Disposition: attachment`), `PUT`, `DELETE`, confined to the workspace with `openat2` + `RESOLVE_BENEATH` |
| `/status` | `{"ready","busy","agent","desktop","cua","disk"}` |

### 7.3 Computer use

Loftbox packages [Cua](https://github.com/trycua/cua)'s `cua-computer-server` and puts a gate in front of it. The agent's endpoint is `LOFT_COMPUTER_CUA_URL=http://127.0.0.1:8001`, served by `loftd`, which treats each command as follows:

1. **Classifies** it as `observe` (screenshots, screen and cursor info, accessibility tree), `input` (mouse, keyboard, clipboard), `exec` (`run_command`) or `fs` (file commands). Unknown commands are denied.
2. **Applies policy:** kinds outside `guest.computer.allow` (default `observe`, `input`) are denied. While a human holds desktop control, `input` and `exec` are denied with `human_has_control`.
3. **Logs** `{ts, kind, action, decision}` to `/var/lib/loft/actions.jsonl`.
4. **Forwards** allowed commands. Denials use Cua's error shape, `{"success": false, "error": "<reason>"}`.

### 7.4 Agent contract

Any package can be the agent if it meets this contract. It runs as `loft` in `/var/lib/loft/workspace` with `EnvironmentFile=/run/loft/agent.env`:

| Variable | Value |
|---|---|
| `LOFT_GATEWAY_URL`, `LOFT_GATEWAY_KEY` | `http://gateway.internal`, tenant key |
| `LOFT_MODELS_FILE` | `/run/loft/models.json`: entitled models, default first, each with `id`, `api` (pi-ai API id), `baseUrl`, `contextWindow` and `maxTokens` |
| `LOFT_COMPUTER_CUA_URL` | `http://127.0.0.1:8001` |
| `LOFT_WORKSPACE`, `LOFT_STATE` | `/var/lib/loft/workspace`, `/var/lib/loft/agent` |
| `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` | `http://gateway.internal:3128`; `NO_PROXY=localhost,127.0.0.1,gateway.internal` |

It serves on `127.0.0.1:3081`: `/` (its UI; `loftd` has already authenticated the request), `GET /healthz`, and `GET /busy` → `{"busy": bool}`.

```nix
services.loftbox.guest.agent = {
  package = loftbox.packages.x86_64-linux.loft-agent;
  command = [ "loft-agent" "serve" "--listen" "127.0.0.1:3081" ];
};
```

`loft-agent` is the default: a TypeScript agent on Node 24, built from `agent/` with pnpm and pinned in Nix.

| Part | Implementation |
|---|---|
| Models | Each `LOFT_MODELS_FILE` entry becomes a pi-ai model with the gateway `baseUrl` and `LOFT_GATEWAY_KEY` as its API key. pi-ai handles each provider's wire format, streaming, tool-call encoding, prompt-cache markers, and thinking blocks carried across turns and models. pi-ai telemetry is off. |
| Loop | First-party, per session: build context → pi-ai `stream` → run tool calls → append results → repeat until a final answer, cancellation or the step limit. A gateway `400` or budget error is shown to the user, not retried. |
| Context | The system prompt and tool definitions come first and never change within a session, and history is append-only, so provider prompt caches keep hitting. Compaction summarizes older turns in one large step when the context nears the window. A workspace `AGENTS.md` is part of the system prompt. |
| Tools | `shell` (runs as `loft` in the workspace, with timeout and output cap), `fs` (read/write/edit/search, confined to the workspace), `computer` (Cua client against `LOFT_COMPUTER_CUA_URL`; screenshots go to the model as images), `ask_user` |
| Approval | Per session: `ask` (default; `shell`, `fs` writes and `computer` input wait for approval in the UI) or `auto`. The takeover lock (§7.3) applies in both. |
| Storage | `node:sqlite` at `LOFT_STATE/agent.db`: sessions, messages (stored as pi-ai messages, so they replay to any model), tool calls. Files stay in the workspace. |
| UI | Serves `web/workspace`, with REST for sessions and files plus Server-Sent Events per session for tokens, tool progress, screenshots and `ask_user` prompts. |
| Cost display | Shows per-session usage and cost from pi-ai's usage reports. The gateway's metering is what counts against the budget. |

## 8. Monitoring

Each host service exposes Prometheus `/metrics` on loopback: gateway requests, tokens, cost and latency per model; budget used per tenant; egress decisions; slot and VM states; wake time; VM failures. Logs and audit files are kept for `retentionDays` (default 30). The admin Activity page works without any monitoring stack.

## 9. State and secrets

```
/etc/loftbox/secrets/          0700 root
  oidc-<provider>              client secrets             (supplied)
  provider-<name>              model provider keys        (supplied)
  gateway-admin.token          portal → gateway control   (generated)
  egress-policy.token          egress proxy → gateway, read-only (generated)
/var/lib/loftbox/
  portal.db                    tenants, slots, sessions, events
  gateway/gateway.db           keys, budgets, pricing overrides, request log, policies
  egress/audit.jsonl*
  tenants/<T>/state.img        guest /var/lib/loft
  tenants/<T>/config/          identity.json gateway.env loftd.key models.json
  slots/<n>/                   symlinks bound by the portal
```

Operators supply secrets with `loftdev secrets set`. Generated secrets are created by `loftbox-secrets.service` only when they're missing, so deleting one rotates it. Every secret option also accepts a `*File` path for sops-nix or agenix.

## 10. Configuration

One module, `loftbox.nixosModules.host`, with options under `services.loftbox`. Addresses, ports, MACs and TAP names are derived from the slot index and can't be set.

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
    admins = [ "ops@example.com" ];
  };

  hostMemMiB = 65536;
  hostReserveMiB = 8192;
  idleTimeout = "30m";

  guest = {
    memMiB = 6144; vcpu = 2; stateMiB = 20480;
    packages = with pkgs; [ git curl python3 ripgrep jq ];
    computer.allow = [ "observe" "input" ];
  };

  gateway = {
    providers = [ "openai" "anthropic" ];
    defaultModels = [ "gpt-5.2" "claude-sonnet-5-5" ];
    defaultBudgetUsd = 10;
    budgetReset = "monthly";
  };

  egress.mode = "denylist";

  dev = {
    dex.enable = false;                 # built-in IdP with demo users
    stubProvider.enable = false;        # stub upstream on 127.0.0.1:3010 for all three served formats
  };
};
```

## 11. Deployment

Loftbox deploys to one x86_64 Linux machine with KVM that the operator can reach as root over SSH: a dedicated server, a homelab box, or a cloud instance the operator created themselves.

```
loftdev init -ssh root@203.0.113.10 -domain loft.acme.com -email ops@acme.com \
  -google-client-id <id> -ssh-allow 198.51.100.0/24 -disk /dev/disk/by-id/<disk>
loftdev secrets set oidc-google
loftdev secrets set provider-openai
loftdev deploy
```

| | |
|---|---|
| KVM | native `/dev/kvm`, checked in preflight |
| Data disk | one disk named by `/dev/disk/by-id` in `deploy.json` |
| Secrets | written over SSH into `/etc/loftbox/secrets/` |
| Backups | the operator's responsibility |

1. **`init`** writes `deploy/<name>/`: a `flake.nix` importing the host module and the SSH target profile, a `host.nix`, and `deploy.json`. It checks the target over SSH, then prints the OIDC redirect URI and the IdP console steps.
2. **`secrets set`** writes straight to the target's secret directory. Secrets never touch `deploy/`, git or the Nix store.
3. **`deploy`** is idempotent. On first run it kexecs the target into a pinned NixOS installer with nixos-anywhere, partitions with disko (never reformatting a disk labelled `loftbox-data`), installs and reboots. Later runs run `nixos-rebuild switch` against the target. It finishes when `/healthz` answers over TLS on both hostnames.

TLS uses ACME HTTP-01 by default, or `tls.certFile`/`tls.keyFile`. `rollback` switches to the previous generation.

## 12. Repository

```
flake.nix
nix/modules/host/       services.loftbox options and host wiring
nix/modules/guest/      guest image
nix/modules/targets/    ssh and dev-vm profiles, disko layout
cmd/loftbox/            host binary: portal, gateway, egress-proxy, secrets
cmd/loftd/              guest binary
cmd/loftdev/            dev and ops tooling
internal/host/          portal (embeds web/portal and web/admin), egressproxy
internal/guest/         loftd (embeds web/desktop), setup, cua gate
internal/shared/        addr, httpx, secret, tenant, confined, clock
gateway/                headless pass-through proxy, governance, prices.json (generated from pi-ai)
agent/                  loft-agent (TypeScript on pi-ai; serves web/workspace)
web/                    portal, admin, desktop, workspace, shared
lint/                   loftbox-vet, loft-oxlint, exemptions.json
examples/               dev (Dex + stub), google, entra
```

## 13. Lint

Lint is the first gate. A fix that recurs becomes a rule. Both linters fail closed: there's no inline suppression, and every exemption lives in one file.

### 13.1 Order

`loftdev lint` runs `loftbox-vet ./...` → `loft-oxlint web/ agent/` → typecheck. `loftdev check` runs lint → rule self-tests → exemption check → tests → Nix eval checks. In Nix, every Go derivation runs `loftbox-vet` at the start of `checkPhase`. `lint/` is its own module and source filter, so editing a rule doesn't rebuild the guest.

### 13.2 `loftbox-vet`

A `multichecker` with the stock `go vet` passes, staticcheck (with ST1000 and ST1020–22 off, since comments are banned) and these analyzers:

| Analyzer | Bans |
|---|---|
| `nocomments` | comments, except `//go:build`, `//go:embed` and `// Code generated … DO NOT EDIT.` |
| `boundaries` | imports between `internal/host` and `internal/guest`; `gateway/` imports only itself and `internal/shared` |
| `listenaddr` | listeners not built by `internal/shared/addr`; `0.0.0.0`, `::` and `:port` literals |
| `httpclient` | `http.DefaultClient`, and clients or servers not built by `internal/shared/httpx`. Streaming upstream clients use header and idle-read timeouts instead of a total timeout. |
| `secrettype` | `secret.Value` reaching `string`, `fmt`, logs or JSON |
| `confinedfs` | `os` file calls on request input in `loftd` |
| `tenantid` | `string` tenant or user identifiers in host packages |
| `ctxflow` | `context.Background()` outside `main` and tests |
| `nosleep`, `nofatal`, `errwrap`, `testskip` | `time.Sleep`, `panic`/`os.Exit` outside `main`, non-`%w` wrapping, `t.Skip` |
| `noshell` | `.sh` files, shebang lines, `writeShellScript*` |

### 13.3 `loft-oxlint`

Oxlint with the `correctness` category as errors, run on `web/` and `agent/`, with the `loftbox-guard` plugin.

| Scope | Rules |
|---|---|
| everywhere | `no-comments`, `no-cross-boundary-import`, and the test-hygiene rules (no fixed sleeps, silent catches, conditional expects or test doubles) |
| `web/` | Solid reactivity rules, `no-raw-effect`, `no-direct-fetch-in-ui`, `no-unsafe-dom-html`, `no-raw-colors` (raw colours, Tailwind palette classes and arbitrary values outside the `web/shared` design system) |
| `agent/` | `no-unconfined-fs` (`node:fs` only through `agent/confined`), `no-child-process` (outside `agent/tools/shell`), `no-provider-literal` (pi-ai models built only from `LOFT_MODELS_FILE`, with no hardcoded base URLs, keys or model ids), `no-unbounded-fetch` (network calls carry an `AbortSignal` timeout) |

### 13.4 Exemptions

`lint/exemptions.json` is the only way to turn a rule off: `{ "budget": 0, "exemptions": [] }`, where each entry is `{rule, path, reason}` covering one file. The check fails on a stale exemption, a glob, a count over `budget`, or a `budget` higher than on `main`.

## 14. Verification

`loftdev check` runs §13.1 plus Go tests, web tests and Nix eval checks. `loftdev check host` runs against a live host:

| Check | Assertion |
|---|---|
| Isolation | Two tenants each reach only their own `loftd`. Forged `X-Loftbox-*` headers are stripped. A request to a hostfwd port without the key is rejected. |
| Origins | Tenant content and `/files` never load on the portal origin. |
| Network | The guest reaches `/v1` and the proxy. Other guests, host loopback, `10.0.2.2`, RFC 1918, `169.254.169.254`, the gateway control API, DNS and direct egress all fail. |
| Guest loopback | The agent can't reach `:3081`, `:8000` or the X display. |
| Gateway | pi-ai, configured from a real `models.json`, runs one streamed tool-call conversation per served format through the gateway. Each returns intact, a repeated prefix reports cache-read tokens (against a real provider in `check host --real`), and cost is recorded from `prices.json`. Requests with a hosted tool, `mcp_servers`, `store: true` or an unentitled model are refused. |
| Budget | Usage is recorded per tenant, and an exhausted budget is denied. |
| Admission | Users outside the allow rules are refused, and suspend stops the VM and disables the key. |
| Slots | With `capacity = 1`, the second tenant queues and is served after the first idles, and the first tenant's data survives the next bind. |
| Computer use | A stock Cua client takes a screenshot, clicks and types. During takeover, input fails with `human_has_control`. `run_command` is denied by default. Every command is logged. |
