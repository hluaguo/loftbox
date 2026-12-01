# Tooling

`loftdev` (`cmd/loftdev`) runs the local developer toolchain. There are no shell scripts in the repo, and `loftbox-vet` bans new ones.

## Commands

| Command | Does |
|---|---|
| `lint [--only go\|web]` | `loftbox-vet`, `loft-oxlint`, typecheck of `agent/`, `claude/`, the four web apps and `web/e2e`; `--only go` is vet only, `--only web` is oxlint and typechecks ([lint.md](lint.md)) |
| `check [--local] [--fast] [host [-real]]` | Everything in [verification.md](verification.md); `--local` runs all native tests and smokes without invoking Nix; `--fast` stops after app tests and builds only `.#loftbox-vet` when Nix is present, unless `--local` is also passed |
| `smoke all` | all offline smoke suites (gateway, DeepSeek fixture, OIDC, packaged agents), without provider credentials |
| `smoke gateway` | streamed tool-result conversations and cached follow-ups on all three gateway formats |
| `smoke deepseek [--stub]` | gateway, pi-ai, ACP approval and file write, persisted session replay, follow-up and usage reconciliation; five small, billed DeepSeek Flash requests from `.dev.env`, or the same chain on a local fixture with `--stub`; legacy `smoke [--stub]` aliases this command |
| `smoke oidc` | local signed OIDC discovery and sign-in round trips for all four presets, no external client secrets |
| `smoke agents [--list-models] [--claude-model id] [--codex-model id]` | opt-in build and actual stdio ACP launch of the pinned Claude Code and Codex profiles, sign-in readiness and text-only fixture prompts (Codex defaults to GPT-6.2 Sol); `--list-models` lists matching priced ids without building the agents; no provider accounts or paid requests |
| `test <go package\|app>...` | run `go test -p 1` for a Go package, or `pnpm test` for `agent`, `claude`, `portal`, `admin`, `workspace` or `desktop`; each target prints its own timing |
| `e2e [Playwright options]` | build the four web apps and local fixture binaries, then run headless Playwright; filter with `--project=portal\|admin\|workspace\|desktop`, `--grep` or a test filename |
| `gen prices -from <pi-ai dir> [-check]` | regenerate `gateway/prices.json`, or verify it matches the pinned pi-ai |
| `stub-provider [-listen address] [-text-only]` | serve the local model fixture; text-only mode never requests tools |
| `slots [-n N]` | print the slot table (TAP name, host and guest IP, MAC, hostfwd) for N slots |
| `up [--deepseek]`, `status`, `ssh <cmd>`, `down` | the dev host VM, offline by default; `--deepseek` loads the local key and enables real DeepSeek Flash in the workspace ([deploy.md](deploy.md)) |
| `web <workspace\|portal\|admin\|desktop>` | Vite dev server for one `web/` app on its real hostname at port 5173, with that app's backend paths proxied to the dev host VM; refuses when the VM is down |

On Linux, install the pinned Go, Node, pnpm and Chromium toolchain, or obtain it through `nix develop`. Build the tool once per checkout:

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev check --local
```

The optional dev shell provides Go 1.27.3, Node 24, pnpm 12 and Chromium. Native lint, package tests, Playwright, `check --local` and the gateway, OIDC and DeepSeek fixture smokes need no Nix or VM. The full check, VM lifecycle and packaged-agent checks still exercise the Nix deployment architecture.

Operator commands are documented in [deploy.md](deploy.md). Set `LOFTBOX_NIX` to wrap operator Nix calls.

## Environment

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- Live `loftdev smoke deepseek` (or the legacy bare `smoke`) and `loftdev up --deepseek` read `DEEPSEEK_API_KEY` from the repository-root `.dev.env`. Offline suites and plain `up` never need it. The ignored file accepts `KEY=value` assignments, optional single or double quotes, comments and an optional `export` prefix. It is parsed as data, never sourced, and the key is not exported to Nix, the VM runner or the agent process. Keep the file mode 0600.
- Model smoke runs use private temporary directories outside the checkout, normally under the user's `loftdev` cache. The gateway and stubs run in-process on ephemeral loopback ports, with a fresh database and virtual key per run. Their client homes, databases, credentials and listeners are cleaned up on completion; no running dev VM is touched.
- `loftdev lint`, `check`, `test`, `e2e` and `web` run `pnpm install --frozen-lockfile` once per workspace they use. The install roots are `agent/`, `claude/`, `lint/oxlint/`, `web/` and the independent `web/e2e/` test workspace.
- `LOFTBOX_CHROMIUM` selects the Chromium executable (path or command). Outside the dev shell, `loftdev e2e` looks for an installed Chromium or Google Chrome, falling back to Playwright's installed Chromium.
- `loftdev lint` runs `loftbox-vet` with `GOMEMLIMIT=2GiB` and batches of 64 packages; set `LOFTDEV_VET_MEMLIMIT` (for example `512MiB`, or `off`) and `LOFTDEV_VET_BATCH` to change them. The limit is soft: see the memory section in [devex.md](devex.md).
- Typechecks run `tsc --incremental` with their build info in `.lab/tsc/`, so an unchanged package costs about 1.1 s instead of 3–5 s. Delete the directory to start over.
- `check --fast` records the input fingerprint of each passing web app suite and of the oxlint self-tests in `.lab/passed/`, and skips the suite while that fingerprint holds. Inputs are all of `web/` plus `gateway/prices.json`, or `lint/oxlint/`, and the Node binary. A failure or an edit during the run records nothing. `loftdev test` and `check` without `--fast` always run.
- `VITEST_MAX_WORKERS` and `LOFTDEV_E2E_WORKERS` set the Vitest and Playwright worker counts. `loftdev` defaults them to 4 and 2, or 2 and 1 when less than 4 GiB is available. `loftdev e2e --workers=N` also works.
- The dev shell unsets Nix's per-shell `TMPDIR`: `nix develop -c` never removes that directory, and `/tmp` is RAM on most distributions.
- `loftdev help`, `loftdev --help` and `loftdev help <command>` exit 0; `loftdev <command> --help` prints that command's purpose.

## Targeted tests

`loftdev test` takes one or more targets. A Go target accepts a package path with or without `./` or `loftbox/`, so `gateway`, `./gateway` and `loftbox/gateway` are the same package. An app target is `agent`, `claude`, `portal`, `admin`, `workspace` or `desktop` (or its `web/` path). Every target runs alone with `go test -p 1` or `pnpm test`, and prints `== <target>` plus its duration and a total.

```bash
loftdev test ./gateway internal/shared/addr
loftdev test workspace
loftdev e2e --project=workspace --grep "permission|approval"
```

## Web apps

`loftdev lint` typechecks `agent/`, `claude/`, `web/portal`, `web/admin`, `web/workspace`, `web/desktop` and `web/e2e`. `loftdev check` also runs each app's Vitest tests and the Playwright suite. For a UI change, `loftdev web` serves one app from its Vite dev server with hot reload and proxies its backend paths to the running dev host VM, so a change costs no Nix build and no VM reboot:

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
