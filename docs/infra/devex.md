# Developer experience

What the loop costs, where it hurts, and what to run when several agents share one host. `PRODUCT.md` §13–§14 record what the checks prove; this page is about their weight.

The incident behind it: several agents ran `loftdev lint` at once, `loftbox-vet` reached 4.0 GB RSS, the kernel killed Orca, and every agent died with it.

## Pain, by what it unblocks

| # | Pain | Evidence measured | Fix | Size | Lands in |
|---|---|---|---|---|---|
| 1 | `loftbox-vet` used to load the whole tree into one process (`packages.LoadAllSyntax`, tests included) and run the stock vet passes, staticcheck and `unused` over every package at once. One run could OOM a shared host. | Before: 596 MB for one package (`internal/shared/addr`, 306 lines), 1.49 GB for seven shared packages (1.7k lines), 2.75 GB for `gateway` plus `internal/shared`, and ~4 GB for the repo (the incident). After: whole `lint --only go` took 15.19 s and peaked at 960,144 KB (938 MB); a `-sandbox` main module took 11.68 s / 810 MB, the lint module 8.61 s / 238 MB, and one package 2.23 s / 217 MB. | Landed: `loftbox-vet` now analyses one package at a time through staticcheck's cached runner, in visible per-module batches of `-batch` packages (default 64, originally 4, `LOFTDEV_VET_BATCH` from `loftdev`); `GOMEMLIMIT=2GiB` remains the backstop. | M | `lint/cmd/loftbox-vet/main.go`, `cmd/loftdev/env.go` |
| 2 | No step durations. A slow run looks hung, and nobody knows whether vet, oxlint or one typecheck owns the time. | Before: `== loftbox-vet`, then silence; a single package `go vet` took 2.52 s and 182 MB while a full vet was the OOM. | Landed: `== step` plus `step: 12.3s`, and `== lint total` / `== check total`, on success and failure. | S | `cmd/loftdev/env.go`, `cmd/loftdev/lint.go`, `cmd/loftdev/check.go` |
| 3 | One-file Go change still runs oxlint and four typechecks; a web change still runs the whole vet. | `loftdev lint` always ran five JS steps plus vet; no flag reached a single half. `pnpm typecheck` exists for `agent`, `web/portal`, `web/admin`, `web/workspace`. | Landed: `loftdev lint --only go\|web`. `go` is vet only; `web` is oxlint plus typechecks. | S | `cmd/loftdev/lint.go` |
| 4 | `go test ./...` starts one test binary per CPU. On a 12-core host with 19 test packages in the main module, up to 12 run at once. | Sample packages: 148 MB (`internal/shared/...` member), 216 MB (`gateway`), 218 MB (`internal/host/portal`), 217 MB (`cmd/loftdev`). Twelve at ~215 MB is ~2.6 GB in test binaries alone, before vet or a Nix build. `-p 1` took the seven-package shared run 0.53 → 1.13 s and the lint module 2.93 → 7.98 s, with the same per-process peak and a lower aggregate. | Landed: `-p 1` on both `go test ./...` calls. | S | `cmd/loftdev/check.go` |
| 5 | Nothing runs the checks on a push. | There was no `.github/workflows` at all; a `.github/workflows/check.yml` with a cheap push job and a `check-full` dispatch job was added, then removed again: every gate is local again. | Open: either accept that correctness depends on a developer running `loftdev check` before finishing, or bring back a runner sized for the ~8 GB full job. | M | — |
| 6 | Help was a usage dump. `--help` was an error, and flag commands ended with `flag: help requested`. | Before: `loftdev --help` printed the 12 usage lines and exited 2; `lint --help` exited 1 with one line; `deploy --help` printed flag defaults then `loftdev: flag: help requested`. | Landed: `loftdev help`, `--help` and `-h` exit 0; every command has a purpose line, and `loftdev help <command>` shows one. | M | `cmd/loftdev/main.go` |
| 7 | `status` and `ssh` said what was wrong, not what to do. | A stopped VM printed `dev VM: stopped` and exited 0; `ssh` said `dev VM is not running`; an unhealthy portal returned a bare `portal: dial tcp … connection refused`. None named `loftdev up` or `.lab/dev/vm.log`. | Landed: `dev VM: stopped (run loftdev up)`, `dev VM is not running (run loftdev up)`, and a dead portal points at the log and `loftdev down && loftdev up`. | S | `cmd/loftdev/devvm.go` |
| 8 | A fresh checkout has no toolchain on `PATH`, and the docs start at `go build`. | `which go` fails outside the dev shell; `nix develop -c true` costs 0.45 s and 287 MB, so re-entry is not the problem. Fresh worktree has no `node_modules` at all; `pnpmInstalled` probed each package, so a first lint in `web/` ran up to four installs (`web/portal`, `web/admin`, `web/workspace`, `web/desktop`) for one workspace, and each of those installs the whole workspace from `web/pnpm-lock.yaml`. | Say `nix develop` first, then build once into `.lab/bin/loftdev`. Use `lint --only` inside the shell. Each command runs a frozen install once per workspace it uses. All web apps share one install, and pnpm verifies the current dependency inputs even when node_modules already exists. | S | `cmd/loftdev/lint.go`, `docs/infra/devex.md`, `README.md` (next round) |
| 9 | No package-scoped Go test verb; `check --fast` did not exist. | `loftdev check` was all or nothing; a Go package change still needed the full Nix and gateway tail. `loftdev test gateway` now runs in 0.14 s and prints `== go test ./gateway` / `go test ./gateway: 140ms` / `== test total: 140ms`. | Landed: `loftdev test <go package|app>...` runs each target alone with `go test -p 1` or `pnpm test`; `loftdev check --fast` runs lint both halves, the lint self-tests, `go test -p 1 ./...`, the four app suites, and `nix build .#loftbox-vet --no-link` when Nix is on `PATH`, then prints the three skipped steps. | S | `cmd/loftdev/test.go`, `cmd/loftdev/check.go`, `cmd/loftdev/main.go` |
| 10 | No hard memory ceiling for one step; GOMEMLIMIT is soft. | 512 MiB GOMEMLIMIT still peaked at 1.14 GB on seven packages. A per-step timeout would not have prevented the OOM; it would only have killed a slow run. | Run the check in a cgroup with `MemoryMax`, or cap the runner, if a hosted runner returns. Keep one full run per host. | L | `cmd/loftdev` plus CI |
| 11 | `web/` docs and `AGENTS.md` claim lint covers less than it does. | The code typechecks and tests `agent`, `web/portal`, `web/admin`, `web/workspace`; three docs said `agent` plus `web/workspace` only, and `tooling.md` said lint skips `web/`. | Corrected this round. | S | `AGENTS.md`, `docs/infra/{tooling,lint,verification}.md` |
| 12 | A new import under `lint/` can leave `loftbox-vet`'s `vendorHash` stale, breaking every Go derivation. | `e129e8a` added `honnef.co/go/tools/lintcmd/*`; `nix build .#loftd` then failed at base with `cannot find module providing package honnef.co/go/tools/lintcmd/cache: import lookup disabled by -mod=vendor`. | Fixed the hash; `check --fast` now builds `.#loftbox-vet` when Nix is on `PATH`, and `docs/infra/nix.md` names that derivation as the proof. | S | `nix/packages/loftbox-vet.nix`, `cmd/loftdev/check.go`, `docs/infra/nix.md` |
| 13 | `/tmp` filled with leftovers, and `/tmp` is RAM: a host with 15 GB had 6.2 GB of it in tmpfs and 8.1 of 8.2 GB swap in use. | Over 7,500 leaked directories. The agent suite left about 140 per run (`loft-acp-*`, `loft-ws-*`, `loft-agent-*`), and every `nix develop -c` left one `nix-shell.*`. | Landed: `tempDir` in the agent tests removes what it made, and the dev shell drops Nix's `TMPDIR`. Entries in `/tmp` before and after the agent, workspace and desktop suites: 1649 and 1649. | S | `agent/test/helpers.ts`, `flake.nix` |
| 14 | A run that changed nothing still paid for almost everything. | Warm steps: vet 4.1 s, oxlint and typechecks 18.6 s, oxlint self-tests 11.4 s, web suites 14.8 s. | Landed: one vet batch per module, incremental `tsc`, one `oxlint --rules` call per self-test run, and fingerprinted skips in `check --fast`. | M | `lint/cmd/loftbox-vet`, `lint/oxlint/run.mjs`, `cmd/loftdev/{lint,passed}.go` |
| 15 | Vitest took one worker per CPU, and Playwright waited 8 s on every known defect. | Workspace suite: 2253 MB over the process tree and 77 CPU-seconds in 8.9 s. Five expected failures cost about 40 s of a 125 s browser run. | Landed: worker counts follow available memory, and expected failures time out in 2 s. | S | `cmd/loftdev/workers.go`, `web/e2e` |

## What one full run costs

Before and after rows 13–15, on a 12-core, 15 GB host in the dev shell. Memory is the peak PSS of the whole process tree, sampled every 100 ms.

| Command | Before | After |
|---|---|---|
| `lint --only go`, nothing changed | 4.1 s | 0.5 s |
| `lint --only go`, cold | 15.2 s, 929 MB | 14.7 s, 1014 MB |
| `lint --only web`, nothing changed | 18.6 s, about 740 MB | 7.5 s, 494 MB |
| oxlint self-tests | 11.0 s | 8.6 s |
| `test workspace` | 8.9 s, 2253 MB, 77 CPU-s | 10.7 s, 1282 MB, 55 CPU-s |
| `e2e`, one worker | 125 s, 1078 MB | 95 s, 1075 MB |
| `e2e`, default | 125 s, 1078 MB | 57 s, 1576 MB |
| `check --local --fast`, nothing changed | about 52 s (sum of its steps) | 11.0 s, 712 MB |

The rows below predate that change.

Measured on this checkout, one process at a time, with a warm Go build cache:

| Step | Wall | Peak RSS | Note |
|---|---|---|---|
| `nix develop -c true` | 0.45 s | 287 MB | re-entry only |
| `go build ./cmd/loftdev` | 1.1 s | 275 MB | warm cache |
| `go build ./lint/cmd/loftbox-vet` | 1.5 s | 318 MB | warm cache |
| `go vet ./cmd/loftdev/` | 2.5 s | 182 MB | one package |
| `go test -count=1 ./cmd/loftdev/` | 0.7 s | 217 MB | one package |
| `loftbox-vet -sandbox -C` on one package | 2.2 s | 217 MB | 306 lines, tests included |
| `loftbox-vet -sandbox -C` on seven shared packages | 4.2 s | 201 MB | 1.7k lines, tests included |
| `loftbox-vet -sandbox -C` on `gateway` plus `internal/shared` | 10.1 s | 972 MB | sqlite's exported types are the heavy part |
| `loftbox-vet -sandbox -C` on the main module | 11.7 s | 810 MB | batch 4 |
| `loftbox-vet -sandbox -C` on the lint module | 8.6 s | 238 MB | batch 4 |
| full `loftdev lint --only go` | 15.2 s | 938 MB | batch 4, final run, exit 0 |
| `nix build .#loftbox-vet --no-link` | 20.2 s | 280 MB | proves the vet `vendorHash` and imports |
| `nix build .#loftd --no-link` | 33.9 s | 306 MB | includes the vet derivation |
| `nix build .#loftbox --no-link` | 34.2 s | 312 MB | includes the vet derivation |

The full run is the useful number: one vet process peaks at about 938 MB over both modules and finishes in 15 s with a warm build cache. The runner loads one package's syntax at a time and reads dependencies from export data and cached facts, so package count no longer drives peak RSS; the heaviest single package (here `gateway`, which imports sqlite) does. The batch size changes how many roots each graph load carries, not how many packages are analysed at once.

`loftbox-vet` still walks every `go.mod` under `-C`, so `-C` chooses the repository root. Within a module it lists packages with `packages.NeedName`, sorts them, and runs the runner on `-batch` package paths at a time. Each boundary prints as `loftbox-vet: <module> batch N/M: <packages>`. Set `LOFTDEV_VET_BATCH` to change it through `loftdev lint`; set `LOFTDEV_VET_MEMLIMIT` to change the soft cap (`off` disables it).

## Targeted runs

```bash
loftdev test ./gateway internal/shared/addr   # two Go packages, one after another
loftdev test workspace                        # web/workspace pnpm test
loftdev e2e --project=workspace               # real headless browser tests against local fixtures
loftdev check --local                         # full native suite, including browser and gateway checks
loftdev check --local --fast                  # lint, self-tests, Go and app tests; no Nix
loftdev check --fast                          # lint, self-tests, Go tests, app tests, vet derivation
loftdev smoke deepseek --stub                 # gateway and ACP lifecycle, metering, no real provider
loftdev smoke all                             # all offline smoke suites, including packaged agents
```

Use `check --local` for the full behavioral regression suite directly on the development machine, with no Nix invocation or VM. It keeps the browser, gateway and ACP fixture checks. Add `--fast` for shorter feedback. Without `--local`, `check --fast` builds `.#loftbox-vet` when Nix is on `PATH`, which proves the vet dependency set and its `vendorHash`; it prints the skipped steps: the headless Playwright suite, the pi-ai pin, the gateway end-to-end test and fixture smoke, and the rest of the Nix checks. The full `loftdev check` is still the pre-finish gate.

## What one worker may safely run at once

This host has 15 GB, with 8 GB already used by agents and 7 GB available at audit time. Treat the full check as host-exclusive.

- **One full `loftdev lint` or `loftdev check` per host at a time.** `lint --only go` is now ~938 MB, so two might fit, but the full check also runs `go test -p 1`, oxlint, Playwright and Nix builds. Local lint, check and e2e share an advisory lock in the user cache directory. The browser suite defaults to two workers and Vitest to four, or one and two when less than 4 GiB is available; every browser test has a fresh fixture. Separate accounts and direct Nix builds still require coordination.
- **Safe beside another worker:** one-package `go vet` or `go test` (180–220 MB each), `go build` (~275 MB), `loftdev --help`, reading code. Keep it to a handful: four such commands still fit well under 1 GB.
- **One oxlint at a time.** The plugins reserve a large fixed address range; concurrent runs are the known panic and overcommit trap.
- **`go test -p 1` is the safe default.** It runs one test binary at a time (~500 MB worst measured) and avoids the ~2.6 GB of parallel binaries.
- **Do not run Nix builds beside a full check.** One Nix check target per invocation and `--max-jobs 1`; the full check is sized at about 8 GB of the host.
- **Before starting a full run**, check `free -g`: leave at least 2 GB available for a single lint, 8 GB for a full check. If the host is busy, use `lint --only web` (no vet) or a single-package test instead.

## CI

There is none. `origin/main` carries no `.github/workflows`, so no push or pull request is gated by a hosted runner and correctness rests on running `loftdev check` (or `check --fast` while iterating) before finishing. The workflow that used to hold the cheap lint jobs and the `check-full` dispatch job is gone with its cache configuration; restoring it means re-sizing the full job for about 8 GB and keeping one `loftbox-vet` process per runner.

## Measurements skipped

The Nix builds above were run one at a time and are the proof that every Go derivation accepts the vet dependency set. `loftdev check`, `loftdev check --fast` (its parser and skip lines are unit-tested), `go test ./...`, `go test -race ./...`, a guest boot, a real provider, full oxlint, full typecheck, `pnpm install`, and the gateway e2e were not run. The other checks that were run: the final `loftdev lint --only go` above, `loftdev test ./gateway internal/shared/addr`, the `-sandbox` module measurements, `go test ./cmd/loftdev/...`, `go test ./cmd/loftbox-vet/`, `go vet` on the changed packages, and `go build`. GNU `time` reports the largest process, not the sum; the runner is serial, so that is the number that matters.
