# AGENTS.md

`loftbox` is a Nix flake that runs multi-tenant AI agent workspaces on one KVM host: OIDC sign-in, one QEMU MicroVM per active user, a Go pass-through gateway that holds every provider key, one workspace UI per guest over any [ACP](https://agentclientprotocol.com) agent (default `loft-agent`, TypeScript on the Pi agent SDK and pi-ai; optional Claude Code and Codex), and a NixOS module for host and guest. `PRODUCT.md` describes the product as it stands: read it before changing behaviour, and update it in the same commit when behaviour changes.

## Components

| Piece | Lives in | Spec |
|---|---|---|
| Host and operator binary `loftbox`: portal, gateway, egress proxy, `init`/`deploy` from `loftbox.yaml` | `cmd/loftbox`, `internal/host` | `PRODUCT.md` §2–§6, §9–§11 |
| Guest binary `loftd`: workspace UI, ACP client, files, desktop, terminal, Cua gate | `cmd/loftd`, `internal/guest` | §7 |
| Pass-through model gateway with budgets and metering | `gateway/` | §6 |
| Default ACP agent on Pi | `agent/` | §7.4 |
| Claude Code agent `loft-claude` (optional, unfree) | `claude/` | §7.4 |
| Codex agent `loft-codex` (optional) | `codex/` | §7.4 |
| Web apps: `workspace`, `portal`, `desktop` and the `shared` design system | `web/` | §2.1, §7.5 |
| Nix modules, packages, agent modules | `nix/`, `examples/` | §10–§12 |
| Local development tooling | `cmd/loftdev` | §2.1, §14 |

There is no admin console. Policy (who may sign in, agents and their sign-in mode, models, budgets, egress) is configuration: `loftbox.yaml` or the NixOS module.

## Commands

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev lint                 # gofmt, go vet, tsc for agent, claude, codex and the web apps
.lab/bin/loftdev check                # lint + go test ./... + every JS test suite
.lab/bin/loftdev check --nix          # also nix flake check
.lab/bin/loftdev test <go pkg|app>    # one Go package or one app (agent, claude, codex, portal, workspace, desktop)
.lab/bin/loftdev up | status | ssh <cmd> | down   # dev host VM (Linux + KVM + Nix)
.lab/bin/loftdev web <workspace|portal|desktop>   # Vite dev server against the dev VM
go build -o .lab/bin/loftbox ./cmd/loftbox
.lab/bin/loftbox init && .lab/bin/loftbox deploy  # deploy from loftbox.yaml
```

`devShells.default` has Go, Node 24, pnpm 12 and Chromium. Before finishing a change, run `loftdev check`. Guest-visible changes also need the dev VM booted (`loftdev up`) and the workspace tried.

## Rules worth keeping

- **Secrets never reach git or `/nix/store`.** They come from `${VAR}` in `loftbox.yaml` (environment or `.env`) and are uploaded over SSH. Never commit `.env`, `.lab/` or `.loftbox/`.
- **`PRODUCT.md` §1 (P1–P10) are the security properties.** Keep them true or change them there explicitly.
- **Listeners and HTTP clients go through `internal/shared/addr` and `internal/shared/httpx`**; tenant ids are `tenant.ID`; `loftd` opens request paths only through `internal/shared/confined`.
- **No shell scripts.** Tooling lives in `cmd/loftdev` (development) and `cmd/loftbox` (deployment).
- **Keep diffs focused**, and fix a bug with a test that fails before the fix.

## Traps

- **Guest RAM is never exactly 2048 MiB** (QEMU `microvm` hangs) and **TAP names are at most 15 characters**. Both are Nix assertions.
- **systemd `path = [...]` replaces `PATH`:** tools an agent's shell needs belong in every agent and terminal unit, not only `environment.systemPackages`.
- **`RestrictSUIDSGID=` makes `openat2` return `ENOSYS`:** `loftd` must not set it, or file access breaks.
- **`PrivateTmp=` hides `/tmp/.X11-unix`:** desktop X clients must not set it, because Xvnc runs `-nolisten local`.
- **pnpm 12.9.0 is pinned in every `packageManager`.**
- **Changing `go.mod` changes every `vendorHash` in `flake.nix`,** and changing a `pnpm-lock.yaml` can change its package's pnpm hash; `nix build` prints the new value.
- **Guest Go tests (pty, Unix sockets) only pass on Linux.**

## Where to read

| Area | Index |
|---|---|
| Behaviour, configuration, deployment | [`PRODUCT.md`](PRODUCT.md) |
| Architecture and its traps | [`docs/architecture/`](docs/architecture/README.md) |
| UI design rules and tokens | [`docs/design-rules/`](docs/design-rules/README.md) |
| Nix and tooling notes | [`docs/infra/`](docs/infra/README.md) |
| Roadmap | [`docs/roadmap/`](docs/roadmap/README.md) |
