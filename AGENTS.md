# AGENTS.md

`loftbox` is a Nix flake that runs multi-tenant AI agent workspaces on one KVM host: OIDC sign-in, one QEMU MicroVM per active tenant, a Go pass-through model gateway that holds every provider key, and one workspace UI in each guest over any [ACP](https://agentclientprotocol.com) agent, by default `loft-agent` (TypeScript on pi-ai). `PRODUCT.md` is the present-tense spec; read it before changing behaviour, and change it in the same commit when behaviour changes.

## Commands

All dev and ops tooling is `loftdev` (`cmd/loftdev`). The repo has no shell scripts.

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev lint                 # loftbox-vet, loft-oxlint, typecheck
.lab/bin/loftdev check                # lint, rule self-tests, go test, agent tests, pi-ai pin, gateway e2e, nix checks
.lab/bin/loftdev up | status | ssh <cmd> | down   # dev host VM (nixos qemu-vm, examples/dev.nix)
.lab/bin/loftdev gen prices -from <pi-ai dir> [-check]
.lab/bin/loftdev init -ssh root@host -domain … -email … -google-client-id … -ssh-allow <cidr> && .lab/bin/loftdev deploy
nix build .#loftbox .#loftd .#loft-agent .#loft-oxlint .#loftbox-vet
nix build .#checks.<system>.oxlint
```

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- `loftdev lint` and `check` run `pnpm install --frozen-lockfile` in `agent/` and `lint/oxlint/` when `node_modules` is missing.

## Layout

| Path | Contents |
| --- | --- |
| `cmd/loftbox`, `internal/host` | host binary: portal, egress proxy, slot QEMU args (`slotvm`) |
| `cmd/loftd`, `internal/guest` | guest binary: loftd (workspace UI, ACP client, files, desktop, terminal, Cua gate and computer MCP), `setup` (tenant binding) |
| `internal/shared` | addr, httpx, secret, tenant, confined, clock, metrics |
| `gateway/` | headless pass-through proxy, budgets, `prices.json` (generated from pi-ai) |
| `agent/` | `loft-agent`: the default ACP agent, Node 24 type stripping, no build step, `tsc` for typecheck only |
| `lint/` | own Go module: `loftbox-vet`, `exemptions.json`; `lint/oxlint`: `loft-oxlint` |
| `nix/modules/{host,guest,targets}`, `nix/packages` | NixOS modules and package derivations |
| `examples/` | `dev` (Dex + stub provider), `google`, `entra` host configs |

## UI SDK

`web/` is a pnpm workspace on Solid 2 (`solid-js`, `@solidjs/web`) and [UI SDK](https://ui-sdk.dev/docs) (`@ui-sdk/solid`, `@ui-sdk/core`), installed in `web/shared`. Apps are Vite single-page apps styled with Tailwind only through the design system in `web/shared`, and tested with Vitest (happy-dom, plus browser mode for popups, focus and layout).

- Before using ui-sdk, follow the `ui-sdk` skill if it's installed, and read `web/shared/node_modules/@ui-sdk/solid/docs/llms.txt`.
- To build a new component, also search `web/shared/node_modules/@ui-sdk/solid/docs/core.md` by heading, and read `rendering.md` next to it.

## Invariants

The properties table in `PRODUCT.md` §1 (P1–P10) is binding. Violating one needs an explicit decision recorded in `PRODUCT.md`. Static ones are Nix assertions, `loftbox-vet` analyzers or `loft-oxlint` rules; keep them that way.

## Discipline

- **Fixes become checks, not prose.** A recurring mistake becomes a `loftbox-vet` analyzer (`lint/vet/`), a `loftbox-guard` rule with a fixture in `lint/oxlint/test-rules.mjs`, a Go test, or a Nix assertion. Don't add rules here.
- **No comments, no inline suppressions.** The only bypass is a `{rule, path, reason}` entry in `lint/exemptions.json` under a budget that can only go down; `oxlint:<plugin>/<rule>` entries belong to `loft-oxlint`.
- **Keep diffs focused:** separate Nix, Go, agent, lint and dev-tooling commits.
- **Before finishing:** `loftdev check`. Guest-visible changes also need the guest booted (`loftdev up`, or a TCG boot of the runner) and `/status` checked.

## Nix Iteration

- The flake is git-filtered: `git add -N <new-file>` before `nix build`, or Nix reports "path is not tracked".
- One guest evaluation serves every slot (`microvm.vms.slot-N.evaluatedConfig`); per-slot drive, 9p and NIC args come from `loftbox qemu-args` at runtime, so check slot wiring in `internal/host/slotvm` tests, not in Nix.
- On small builders, evaluate first and build the drv separately (`nix eval --raw …drvPath`, then `nix build "$D^out"`), one check per invocation, with `max-jobs = 1`.
- Each Go package has a narrow source fileset in `flake.nix`. Keep `nix/` and `lint/` rules out of the guest's sources so lint or module edits don't rebuild the guest.

## Non-Obvious Gotchas

- **systemd `path = [...]` replaces `PATH`:** tools for an agent's shell go in every agent unit's `path` in `nix/modules/guest`, not only `environment.systemPackages`.
- **`RestrictSUIDSGID=` blocks `openat2`** (seccomp returns `ENOSYS`), which `internal/shared/confined` needs; loftd must not set it (asserted).
- **`PrivateTmp=` hides `/tmp/.X11-unix`:** Xvnc runs `-nolisten local`, so desktop X clients must not set it (asserted).
- **python-xlib ignores `FamilyWild` Xauthority entries:** setup writes a `FamilyLocal` entry for the hostname as well, or Cua can't open the display.
- **oxlint JS plugins reserve a large fixed address range:** on a Linux box with little RAM and heuristic overcommit it panics in `oxc_allocator`; give it more memory or `vm.overcommit_memory=1`.
- **pnpm 12.9.0, pinned in each `packageManager`** to match nixpkgs `pnpm_12`, so local and Nix installs agree; a newer global pnpm switches to it automatically. Lockfiles record pnpm itself under `packageManagerDependencies`. `fetchPnpmDeps` uses `fetcherVersion = 5`, and `lint/oxlint` pins `supportedArchitectures` so its hash is platform-independent.
- **Guest RAM ≠ 2048 MiB and TAP names ≤ 15 characters** (P9, asserted).
- **Never commit `.lab/`, `.lab-ssh/` or any secret; secrets go through `loftdev secrets set`, never into `deploy/`.** Secrets never enter the Nix store (P7).
