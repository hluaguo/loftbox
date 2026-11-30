# Tooling

`loftdev` (`cmd/loftdev`) runs the local developer toolchain. There are no shell scripts in the repo, and `loftbox-vet` bans new ones.

## Commands

| Command | Does |
|---|---|
| `lint [--only go\|web]` | `loftbox-vet`, `loft-oxlint`, typecheck of `agent/`, `web/portal`, `web/admin` and `web/workspace`; `--only go` is vet only, `--only web` is oxlint and typechecks ([lint.md](lint.md)) |
| `check [--fast] [host [-real]]` | Everything in [verification.md](verification.md); `--fast` stops before the pi-ai pin and gateway e2e, builds `.#loftbox-vet` when Nix is present, and skips the rest of the Nix checks |
| `smoke all` | all offline smoke suites (gateway, DeepSeek fixture, OIDC, packaged agents), without provider credentials |
| `smoke gateway` | streamed tool-result conversations and cached follow-ups on all three gateway formats |
| `smoke deepseek [--stub]` | gateway, pi-ai, ACP approval and file write, persisted session replay, follow-up and usage reconciliation; five small, billed DeepSeek Flash requests from `.dev.env`, or the same chain on a local fixture with `--stub`; legacy `smoke [--stub]` aliases this command |
| `smoke oidc` | local signed OIDC discovery and sign-in round trips for all four presets, no external client secrets |
| `smoke agents [--list-models] [--claude-model id] [--codex-model id]` | opt-in build and actual stdio ACP launch of the pinned Claude Code and Codex profiles, sign-in readiness and text-only fixture prompts (Codex defaults to GPT-6.2 Sol); `--list-models` lists matching priced ids without building the agents; no provider accounts or paid requests |
| `test <go package\|app>...` | run `go test -p 1` for a Go package, or `pnpm test` for `agent`, `portal`, `admin` or `workspace`; each target prints its own timing |
| `gen prices -from <pi-ai dir> [-check]` | regenerate `gateway/prices.json`, or verify it matches the pinned pi-ai |
| `stub-provider [-listen address] [-text-only]` | serve the local model fixture; text-only mode never requests tools |
| `slots [-n N]` | print the slot table (TAP name, host and guest IP, MAC, hostfwd) for N slots |
| `up`, `status`, `ssh <cmd>`, `down` | the dev host VM ([deploy.md](deploy.md)) |
| `web <workspace\|portal\|admin\|desktop>` | Vite dev server for one `web/` app on its real hostname at port 5173, with that app's backend paths proxied to the dev host VM; refuses when the VM is down |

Inside `nix develop`, build the tool once per checkout:

```bash
nix develop
go build -o .lab/bin/loftdev ./cmd/loftdev
```

The dev shell provides Go 1.27, Node 24 and pnpm 12, which is everything the commands need. In a fresh shell `go` is not on `PATH`, which is the first thing a newcomer hits.

Operator commands are documented in [deploy.md](deploy.md). Set `LOFTBOX_NIX` to wrap operator Nix calls.

## Environment

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- Only live `loftdev smoke deepseek` (or the legacy bare `smoke`) reads `DEEPSEEK_API_KEY` from the repository-root `.dev.env`. Offline suites never need it. The ignored file accepts `KEY=value` assignments, optional single or double quotes, comments and an optional `export` prefix. It is parsed as data, never sourced, and the key is not exported to the agent process. Keep the file mode 0600.
- Model smoke runs use private temporary directories outside the checkout, normally under the user's `loftdev` cache. The gateway and stubs run in-process on ephemeral loopback ports, with a fresh database and virtual key per run. Their client homes, databases, credentials and listeners are cleaned up on completion; no running dev VM is touched.
- `loftdev lint`, `check`, `test` and `web` run `pnpm install --frozen-lockfile` once per workspace they use. The install roots are `agent/`, `lint/oxlint/` and `web/`.
- `loftdev lint` runs `loftbox-vet` with `GOMEMLIMIT=2GiB` and batches of 4 packages; set `LOFTDEV_VET_MEMLIMIT` (for example `512MiB`, or `off`) and `LOFTDEV_VET_BATCH` to change them. The limit is soft: see the memory section in [devex.md](devex.md).
- `loftdev help`, `loftdev --help` and `loftdev help <command>` exit 0; `loftdev <command> --help` prints that command's purpose.

## Targeted tests

`loftdev test` takes one or more targets. A Go target accepts a package path with or without `./` or `loftbox/`, so `gateway`, `./gateway` and `loftbox/gateway` are the same package. An app target is `agent`, `portal`, `admin` or `workspace` (or its `web/` path). Every target runs alone with `go test -p 1` or `pnpm test`, and prints `== <target>` plus its duration and a total.

```bash
loftdev test ./gateway internal/shared/addr
loftdev test workspace
```

## Web apps

`loftdev lint` typechecks `agent/`, `web/portal`, `web/admin` and `web/workspace`, and `loftdev check` also runs each app's tests. For a UI change, `loftdev web` serves one app from its Vite dev server with hot reload and proxies its backend paths to the running dev host VM, so a change costs no Nix build and no VM reboot:

```bash
loftdev up             # once, if the dev VM is not already running
loftdev web workspace  # http://ws.loftbox.localhost:5173/
```

The app binds its real hostname on port 5173 so the browser sends the session cookies the VM already issued, which ignore the port: `ws.loftbox.localhost` for `workspace` and `desktop` (`/desktop/`), `portal.loftbox.localhost` for `portal` and `admin` (`/admin/`). One app runs at a time, because two apps on one hostname share the port. The proxy table lives in that app's `vite.config.ts`: it sends the backend paths to `http://127.0.0.1:8080` with the Host header the VM routes on, websockets included, so `/status` answers what the guest answers rather than a 502. Sign-in is the exception: `/login` is proxied, but the portal then redirects to its public URL at `:8080`, and the session it ends up with is still shared with the dev server because cookies ignore the port.

Without the command, the same dev server is one pnpm call, since the four apps are one pnpm workspace:

```bash
pnpm --dir web install --frozen-lockfile
pnpm --filter @loftbox/workspace dev
```

`loft-oxlint` covers the whole tree, so a `web/` change needs `loftdev lint --only web`.
