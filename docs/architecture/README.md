# Architecture

Where each part of Loftbox lives, how the parts talk to each other, and the traps that the spec does not spell out. `PRODUCT.md` §2–§7 records what the system does today; these pages map the code that does it.

| Page | Covers |
|---|---|
| [host.md](host.md) | The host binary `loftbox`: portal, identity, slot binding, VM lifecycle, admin API |
| [tenancy.md](tenancy.md) | What separates tenants on the host: the per-slot uid and share that keep a bound slot's credentials from every other slot, and what still does not |
| [guest.md](guest.md) | `loftd`, `setup`, guest units and users, files, desktop, terminal, the Cua gate |
| [gateway.md](gateway.md) | The pass-through gateway: served formats, request checks, metering, budgets, control API |
| [network.md](network.md) | TAP and SLiRP, guest firewall, host nftables, Caddy, the egress proxy |
| [agents.md](agents.md) | ACP: agent sockets, `loftd`'s client, sessions, `loft-agent` |
| [pi-harness.md](pi-harness.md) | Native Pi SDK, progressive tool discovery and Office documents |
| [acp.md](acp.md) | The `/acp/ws` envelope field by field, the declared capabilities, the session lifecycle, and every known deviation from ACP v1 |
| [web.md](web.md) | The web apps, `/acp/ws`, and the HTTP surface they use |
| [byo-subscription.md](byo-subscription.md) | Agents on the user's own Claude or ChatGPT plan: provider terms, the credential guarantees, terminal and URL sign-in, the vault, ban risk |
| [ades.md](ades.md) | How Orca, T3 Code and Cindy let one person supervise several agents, and what Loftbox adopts, keeps or rejects |

## Repository map

| Path | Contents |
| --- | --- |
| `cmd/loftbox`, `internal/host` | host binary: portal, egress proxy, slot QEMU args (`slotvm`), and the operator commands `init`, `deploy`, `rollback`, `secrets` |
| `cmd/loftd`, `internal/guest` | guest binary: `loftd` (workspace UI, files, desktop, Cua gate, routines), `acp` (the ACP client), `mcpsrv` (computer MCP), `pty`, `setup` (tenant binding), `vault` (encrypted agent homes) |
| `cmd/loftdev` | local development tooling, the stub provider and the dev host's fixtures (`fixtures.nix`) |
| `internal/shared` | addr, clock, confined, httpx, metrics, secret, sessionarchive, tenant; browsertest and reporoot for tests and tooling |
| `gateway/` | headless pass-through proxy, budgets, `prices.json` (generated from pi-ai) |
| `agent/` | `loft-agent`: the default ACP agent, Node 24 type stripping, no build step, `tsc` for typecheck only |
| `claude/` | `loft-claude`: Claude Code through Anthropic's Agent SDK, optional and unfree, same Node setup |
| `codex/` | `loft-codex`: native Codex app-server to ACP, optional; [adapter design](codex.md) |
| `web/` | pnpm workspace: `shared` (design system, API clients) and the apps `workspace`, `portal`, `admin`, `desktop`; `e2e` is its own workspace for Playwright |
| `lint/` | own Go module: `loftbox-vet`, `exemptions.json`; `lint/oxlint`: `loft-oxlint` |
| `nix/modules/{host,guest,targets}`, `nix/packages` | NixOS modules and package derivations |
| `examples/` | `dev`, `google` and `entra` host configs; `agents/` holds the Claude Code and Codex profiles |

## Properties

The table in `PRODUCT.md` §1 (P1–P10) holds until it is changed there. Changing one needs an explicit recorded decision. The static ones are Nix assertions, `loftbox-vet` analyzers or `loft-oxlint` rules; keep them that way rather than restating them here.
