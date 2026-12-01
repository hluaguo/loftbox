# AGENTS.md

`loftbox` is a Nix flake that runs multi-tenant AI agent workspaces on one KVM host: OIDC sign-in, one QEMU MicroVM per active tenant, a Go pass-through gateway that holds every provider key, one workspace UI per guest over any [ACP](https://agentclientprotocol.com) agent (default `loft-agent`, TypeScript on the native Pi agent SDK and pi-ai), and a NixOS module for host and guest. `PRODUCT.md` describes the product as it stands at this commit: read it before changing behaviour, and change it in the same commit when the behaviour changes.

This file is the entry point: the project in one screen, the rules that bite, and where to read the rest.

## Components

| Piece | Lives in | Spec |
|---|---|---|
| Host and operator binary `loftbox`: services, deployment, secrets, `qemu-args` | `cmd/loftbox`, `internal/host` | `PRODUCT.md` §2–§6, §9, §11 |
| Guest binary `loftd`: workspace UI, ACP client, files, desktop, terminal, Cua gate | `cmd/loftd`, `internal/guest` | §7 |
| Pass-through model gateway with budgets and metering | `gateway/` | §6 |
| Default ACP agent on native Pi | `agent/` | §7.4 |
| Claude Code agent `loft-claude` on the Claude Agent SDK, optional and unfree | `claude/` | §7.4 |
| Codex agent `loft-codex` on the native app-server, optional | `codex/` | §7.4 |
| Web apps: `workspace`, `portal`, `admin`, `desktop`, the `shared` design system, and the Playwright suite `e2e` | `web/` | §2.1, §6, §7.5 |
| Nix modules, packages, deployment profiles | `nix/`, `examples/` | §10–§12 |
| Local development tooling (no shell scripts) | `cmd/loftdev` | §2.1, §11, §14 |
| Linters: `loftbox-vet`, `loft-oxlint` | `lint/` | §13 |

## Lint-enforced

- **No comments.** `loftbox-vet/nocomments` and `loftbox-guard/no-comments` allow only `//go:build`, `//go:embed` and generated-code headers. Rename, split or delete instead.
- **No inline suppressions.** The only bypass is a `{rule, path, reason}` entry in `lint/exemptions.json`, whose budget is 0 and can only go down; `oxlint:<plugin>/<rule>` entries belong to `loft-oxlint`.
- **No shell scripts.** No `.sh` or `.bash` files, no shebang lines, no `writeShellScript*`. Local developer tooling goes in `cmd/loftdev` and deployment commands go in `cmd/loftbox`.
- **Listeners and HTTP clients through `internal/shared/addr` and `internal/shared/httpx`.** No `:port` literals, no `0.0.0.0`, no `http.DefaultClient`, no total timeouts on streaming clients.
- **Tenant and user identifiers are `tenant.ID`, never `string`**, in host packages.
- **`loftd` opens request paths only through `internal/shared/confined`** (`openat2` + `RESOLVE_BENEATH`), never `os.Open` on a request value.
- **No `time.Sleep`, no `panic`/`os.Exit` outside `main`, no `t.Skip`; wrap errors with `%w`.**

## Invariants and discipline

- **Secrets never reach git or `/nix/store`** (P7). Use `loftbox secrets set`; never commit `.dev.env`, `.lab/`, `.lab-ssh/` or anything under `deploy/` with a secret in it.
- **`PRODUCT.md` §1 (P1–P10) holds until changed there.** Changing one needs an explicit decision recorded in that table, and the static ones stay Nix assertions, `loftbox-vet` analyzers or `loft-oxlint` rules.
- **A recurring mistake becomes a check, not prose:** an analyzer in `lint/vet/`, a `loftbox-guard` rule with a fixture in `lint/oxlint/test-rules.mjs`, a Go test, or a Nix assertion.
- **A review finding is proved before it is fixed.** Reading the code is how a finding is found; it is not the evidence. Before a fix, reproduce it: a test that fails on the current tree, a measured number (contrast from the tokens, peak RSS, a `nix eval` value, a request that is accepted when it should be refused), or an `rg` count for a structural rule. The fix comes with the same reproduction failing before and passing after, and where possible the reproduction becomes a permanent check so it cannot come back.
- **Keep diffs focused:** separate Nix, Go, agent, lint and dev-tooling commits.

## Commands

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev lint                 # loftbox-vet, loft-oxlint, agent, claude, codex, all web app and Playwright typechecks; --only go|web for one half
.lab/bin/loftdev check                # lint, rule self-tests, go test -p 1, agent, claude, codex and web tests, headless Playwright, pi-ai pin, gateway e2e, fixture smoke, nix checks
.lab/bin/loftdev check --local        # all native checks, including Playwright and gateway fixtures, without invoking Nix
.lab/bin/loftdev check --local --fast # lint, rule self-tests, Go and app tests only; no Nix or VM; skips web suites and oxlint self-tests whose inputs already passed
.lab/bin/loftdev check --fast         # same through the app tests, plus .#loftbox-vet when nix is on PATH; skips Playwright, pi-ai pin, gateway e2e, fixture smoke and full nix checks
.lab/bin/loftdev e2e [--project=workspace] [--grep pattern] # headless Playwright on the built apps and isolated local Go fixtures
.lab/bin/loftdev smoke all            # all offline suites, including the optional packaged agents
.lab/bin/loftdev smoke gateway        # all three native gateway formats
.lab/bin/loftdev smoke deepseek [--stub] # ACP, file approval, replay and metering; live key in .dev.env or local fixture
.lab/bin/loftdev smoke oidc           # Google, Entra, generic OIDC and Dex round trips with local signed identity fixtures
.lab/bin/loftdev smoke agents [--list-models]  # opt-in real packaged Claude Code and Codex agents (GPT-6.2 Sol), or list priced ids
.lab/bin/loftdev test <go pkg|app>... # go test -p 1 or pnpm test for agent, claude, codex, portal, admin, workspace or desktop
.lab/bin/loftdev up [--deepseek] | status | ssh <cmd> | down   # dev host VM; optional live key from .dev.env
.lab/bin/loftdev gen prices -from <pi-ai dir> [-check]
go build -o .lab/bin/loftbox ./cmd/loftbox
.lab/bin/loftbox init -ssh root@host -domain … -email … -google-client-id … -ssh-allow <cidr> && .lab/bin/loftbox deploy
nix build .#loftbox .#loftd .#loft-agent .#loft-oxlint .#loftbox-vet
```

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- `devShells.default` has Go, Node 24, pnpm 12 and Chromium; developers with these tools already installed can run `check --local` and `e2e` directly on Linux without Nix or a VM. `loftdev lint`, `check` and `e2e` run `pnpm install --frozen-lockfile` once per workspace used by the invocation.
- **Before finishing:** `loftdev check`. Guest-visible changes also need the guest booted (`loftdev up`, or a TCG boot of the runner) and `/status` checked.

## Where to read

| Area | Index |
|---|---|
| Behaviour, deployment, verification | [`PRODUCT.md`](PRODUCT.md), which opens with the Status section |
| Product & UX: strategy, principles, feature gate, userflows | [`docs/product-rules/README.md`](docs/product-rules/README.md) |
| Planned capabilities and their priorities | [`docs/roadmap/README.md`](docs/roadmap/README.md) |
| Design: visual spec, tokens, components, stubs. Any UI, copy, layout or interaction change starts here | [`docs/design-rules/README.md`](docs/design-rules/README.md) |
| Architecture: host, guest, gateway, network, agents, web, and their traps | [`docs/architecture/README.md`](docs/architecture/README.md) |
| Infrastructure: Nix, `loftdev`, lint, deploy, verification | [`docs/infra/README.md`](docs/infra/README.md) |

These documents are the current agreement, not a constitution. The product will change, and the docs change with it in the same commit. The code is what runs, so a document that disagrees with it is stale until someone decides which side is wrong: fix the mistaken one, and if the decision is new, record it in `PRODUCT.md` (behaviour) or `docs/design-rules/` (look and response) before the code that depends on it.

## Traps that have bitten

- **Guest RAM is never exactly 2048 MiB** (QEMU `microvm` hangs) and **TAP names are at most 15 characters**. Both are assertions.
- **systemd `path = [...]` replaces `PATH`:** tools an agent's shell needs belong in every agent and terminal unit, not only `environment.systemPackages`.
- **`RestrictSUIDSGID=` makes `openat2` return `ENOSYS`:** `loftd` must not set it, or file access breaks.
- **`PrivateTmp=` hides `/tmp/.X11-unix`:** desktop X clients must not set it, because Xvnc runs `-nolisten local`.
- **pnpm 12.9.0 is pinned in every `packageManager`**; a newer global pnpm switches to it automatically.
- **oxlint's JS plugins panic on little RAM with heuristic overcommit**; give it memory or set `vm.overcommit_memory=1`.
- **`loftbox-vet` holds one package's syntax at a time, not the whole tree:** 217 MB for one package and about 1 GB for the whole repo at any `-batch`, against 4 GB before batching. It runs staticcheck's cached runner per package and prints each batch boundary. `loftdev lint` also sets `GOMEMLIMIT=2GiB` (`LOFTDEV_VET_MEMLIMIT` overrides it, `LOFTDEV_VET_BATCH` sets the batch size), but the limit is soft: one full lint per host ([devex.md](docs/infra/devex.md)).

More, with the reasoning, in [`docs/architecture/`](docs/architecture/README.md) and [`docs/infra/`](docs/infra/README.md).
