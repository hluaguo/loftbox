# Tooling

`loftdev` (`cmd/loftdev`) runs the local developer toolchain. There are no shell scripts in the repo.

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
```

| Command | Does | Needs |
|---|---|---|
| `lint [--only go\|web]` | `gofmt -l` on project sources (excluding hidden directories, `vendor` and `node_modules`), `go vet ./...`, and `tsc` for `agent/`, `claude/`, `codex/` and the web apps | Go, Node 24, pnpm 12 |
| `check [--nix]` | lint, `go test ./...`, every Node and Vitest suite; `--nix` adds `nix flake check` | as lint; Nix for `--nix` |
| `test <go package\|app>...` | `go test` for a Go package, or `pnpm test` for `agent`, `claude`, `codex`, `portal`, `workspace` or `desktop` | as lint |
| `up`, `status`, `ssh <cmd>`, `down` | the dev host VM: Dex demo accounts (`alice`, `bob`, `carol` @ `loftbox.test`, password `loftbox`) and the stub model provider, at `http://portal.loftbox.localhost:8080` | x86_64 Linux, `/dev/kvm`, Nix |
| `web <workspace\|portal\|desktop>` | Vite dev server for one app on its real hostname at port 5173, with backend paths proxied to the dev VM | a running dev VM |
| `stub-provider [-listen address] [-text-only]` | serve the local model fixture | Go |
| `gen prices -from <pi-ai dir> [-check]` | regenerate `gateway/prices.json` from the pinned pi-ai | Go |
| `slots [-n N]` | print the slot table (TAP name, host and guest IP, MAC, hostfwd) | Go |

`LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.

The dev VM's size is in `nix/modules/targets/dev-vm.nix` (8 GiB, 4 cores) and `examples/dev.nix` (two 3 GiB workspaces). Change them there to suit your machine.

`lint`, `check` and `test` run `pnpm install --frozen-lockfile` once per workspace they touch.

## Live DeepSeek smoke deployment

`loftdev up --deepseek-key-file /private/path/key` selects `nixosConfigurations.dev-deepseek`: the local dev host with exactly one 3072 MiB workspace slot, the default Loft agent, demo Dex sign-ins, and real `deepseek-flash` through the gateway. The stub provider is omitted. Multiple tenants remain supported; a second tenant queues while the slot is occupied. The host VM still uses 8 GiB, in addition to the single nested workspace VM.

The input file is copied with mode 0600 to ignored `.lab/dev/share/deepseek.key`; the host VM installs it into `/etc/loftbox/secrets/provider-deepseek`, and systemd delivers it to the gateway. The key's contents never enter a Nix expression or the store. This profile makes billable provider calls, with a $2 default budget per tenant (in-flight requests can overshoot). Keep the runtime key for reboots; remove it when retiring the test environment. Never put the key in command arguments or a tracked file.

Stop a running dev VM before selecting a different profile. The two profiles share the dev disk and ports. `loftdev status` may show the stub unit as inactive in the live profile; that is expected. Fresh provider authentication and live model availability still need verification against DeepSeek.
