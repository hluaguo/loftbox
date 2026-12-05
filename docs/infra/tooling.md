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
