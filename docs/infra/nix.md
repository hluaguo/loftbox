# Nix

One flake builds the host binary, the guest binary, the agent, the linters, the web UIs and the two NixOS modules. `PRODUCT.md` §2, §10 and §12 record the relevant behaviour; this page is about how the build is wired and how to iterate without rebuilding the world.

## Flake outputs

| Output | Contents |
|---|---|
| `packages.<system>` | `loftbox`, `loftdev`, `loftd`, `loftbox-vet`, `web-workspace`, `web-portal`, `web-admin`, `web-desktop`, `loft-agent`, `loft-oxlint`, `cua-computer-server`; `default` is `loftbox` |
| `devShells.<system>.default` | Go 1.27, Node 24, pnpm 12, Chromium for headless browser checks |
| `nixosModules` | `host`, `guest`, `targets.ssh`; `default` is `host` |
| `nixosConfigurations` | `dev` (the offline qemu-vm host), `dev-deepseek` (the same host with the live DeepSeek provider, bootstrapped by `loftdev up --deepseek`), `example-google`, `example-entra` |
| `checks.<system>` | `loftbox-vet`, `loftbox`, `loftd`, `loftdev`, the four web apps, `loft-agent`, `loft-codex`, `loft-oxlint`, the host source boundary, the oxlint run over `web/`, `agent/`, `claude/` and `codex/`, and the `prices.json` pin. `cua-computer-server` is a package but not a check |

## Packages

`nix/packages/go.nix` is the shared Go builder: `buildGoModule` with `go_1_27`, `CGO_ENABLED=0`, stripped ldflags, and a `checkPhase` that runs `loftbox-vet -sandbox -C .` before `go test`. Each package passes its own `dirs`, `subPackages`, `testPackages` and `vendorHash`, so the source filter stays narrow:

| Package | Sources |
|---|---|
| `loftbox` | `internal/host`, `internal/shared`, `gateway`, `cmd/loftbox` |
| `loftdev` | `internal/host`, `internal/shared`, `gateway`, `cmd/loftdev` |
| `loftd` | `internal/guest`, `internal/shared`, `cmd/loftd` |

`loftd` passes `webDist` with `internal/guest/loftd/workspace = web-workspace` and `internal/guest/loftd/viewer = web-desktop`, and `loftbox` does the same for `internal/host/portal/webdist/{portal,admin}`, so `preBuild` deletes each placeholder directory and copies the built app in before `go:embed` runs. `web-workspace.nix` builds its app with `stdenvNoCC`, `pnpm_12` and `fetchPnpmDeps` (`fetcherVersion = 5`, the same as `loft-agent.nix`) over the `web/` pnpm workspace, and installs `web/workspace/dist`. The Go source filter excludes `nix/` and `lint/` on purpose, so editing a module or a lint rule does not rebuild the guest, and a `web/` edit does not rebuild the host binaries.

The other derivations:

- `loft-agent.nix` fetches pnpm deps (`fetcherVersion = 5`), runs `pnpm typecheck` in `buildPhase`, `pnpm test` in `checkPhase`, and installs with `pnpm install --prod --offline`, wrapped around Node with `--disable-warning=ExperimentalWarning` and `NODE_ENV=production`.
- `loft-claude.nix` builds `claude/` the same way, and fails unless `@anthropic-ai/claude-agent-sdk` names the packaged `claude-code` version as its `claudeCodeVersion`: after a nixpkgs bump, move both together. The SDK's bundled platform binaries are dropped in `claude/pnpm-workspace.yaml`, the wrapper points `LOFT_CLAUDE_EXECUTABLE` at `pkgs.claude-code`, and its peer packages are development dependencies only for types. It is unfree, so it is neither a flake package nor a check; `loftdev smoke agents` builds it.
- `loft-codex.nix` builds and checks `codex/` with the ACP SDK, and its wrapper points `LOFT_CODEX_EXECUTABLE` at the pinned published package from `codex-cli.nix`. The optional Codex profile uses this package instead of the former npm adapter.
- `codex-cli.nix` pins the published Codex CLI 0.172.0 native npm distribution and companion resources for each Linux architecture, checks the installed CLI version, and leaves the binaries unmodified. The optional Codex profile points its ACP adapter at that package instead of the older CLI in the flake-wide nixpkgs pin, so GPT-6.2 works without upgrading the entire host.
- `loft-oxlint.nix` carries the oxlint JS plugins, pinned so its hash is platform independent (`supportedArchitectures`).
- `cua-computer-server.nix` pins the Python service the guest runs on loopback.
- `loftbox-vet.nix` builds the analyzer binary used by `loftdev lint` and by every Go derivation's `checkPhase`. `.#loftbox-vet` (the same derivation as `checks.<system>.loftbox-vet`) is the one that proves the vet dependency set: its `vendorHash` covers every import under `lint/`, including `honnef.co/go/tools/lintcmd/*`, and every Go derivation depends on it. `loftdev check --fast` builds it with `nix build .#loftbox-vet --no-link` when Nix is on `PATH`; the full check reaches it through `checks.<system>`. `check --local` skips the Nix builds even when combined with `--fast`.

pnpm is pinned to 12.9.0 in each `packageManager`, matching nixpkgs `pnpm_12`; a newer global pnpm switches to the pinned one by itself. Lockfiles record pnpm itself under `packageManagerDependencies`.

## Modules

`nix/modules/host` declares `services.loftbox` and every host unit, `nix/modules/guest` builds the guest image, `nix/modules/targets` holds the SSH profile and the disko layout for deployment, plus the dev VM.

`cmd/loftdev/deepseek.nix` extends only the dev configuration. The gateway and portal wait for explicit startup: `loftdev up --deepseek` streams the provider key into the host's `/run/loftdev/` over SSH, then starts the portal, which depends on the gateway and the one-shot `loftdev-deepseek-models` service. The latter reconciles the priced Flash model into the persisted dev defaults and existing dev keys through the gateway control API, without making assumptions about the OIDC subject encoding. The ordinary `dev` profile and deployment configurations do not load this credential or run this service. Both dev variants use the same guest runner and persisted VM disk. The full check evaluates the provider and credential wiring for both variants without reading the key.

Static invariants are assertions rather than prose. The host module asserts that RAM is never exactly 2048 MiB, that the TAP names fit 15 characters, that the two origins differ, that at least one OIDC provider exists, that TLS files are set together, that no OIDC secret path is inside `/nix/store`, that the per-slot overhead fits in `hostReserveMiB` and the guests fit in `hostMemMiB` ([../architecture/host.md](../architecture/host.md) has that arithmetic), and that every `loftbox-*` unit keeps the shared `hardening` sandbox (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`). Two more repeat what the portal's `Config.Validate` and `ProviderConfig.validate` refuse at startup, so they fail `nix eval` instead of leaving a unit that restarts until systemd gives up: a `microsoft` preset without `tenantId` or with email rules, a `generic` or `dex` preset without `issuer`, an empty `clientId`, and a `guest.stateMiB` below 1024. `loftbox-secrets` writes the service tokens as root and now runs under that sandbox too, with `ReadWritePaths` on the secrets directory only. The deployment target module asserts that `deploy.sshKeys` is not empty — an empty list with `PasswordAuthentication = false` is an unreachable machine — and that `boot.loader.systemd-boot.configurationLimit` times the 40 MiB a generation costs in the ESP fits the ESP size the module writes ([deploy.md](deploy.md) has that arithmetic). The guest module asserts the four `RestrictSUIDSGID`/`PrivateTmp`/socket-ordering properties and validates agent names, `defaultAgent` and commands; [../architecture/guest.md](../architecture/guest.md) explains why each exists.

## Iterating

- The checkout's flake is git-filtered: `git add -N <new-file>` before `nix build`, or Nix reports "path is not tracked". `loftdev check` also uses a Git flake reference for its impure evaluations, and checks that `.dev.env`, `.lab` and `.lab-ssh` are absent from the flake source. An explicit `path:` reference to the checkout or `builtins.getFlake (toString ./.)` can put ignored files in the Nix store; do not use that form with local credentials.
- Evaluate first, build the derivation separately on a small builder: `nix eval --raw .#…drvPath`, then `nix build "$drv^out"`, one check per invocation, with `max-jobs = 1`.
- One guest evaluation serves every slot (`microvm.vms.slot-N.evaluatedConfig`); per-slot drive, 9p and NIC args come from `loftbox qemu-args` at runtime, so slot wiring is tested in `internal/host/slotvm`, not in Nix.
- `LOFTDEV_NIX` wraps every `nix` call `loftdev` makes, for building inside a container.
