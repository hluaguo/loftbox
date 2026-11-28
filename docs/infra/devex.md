# Developer experience

What the loop costs, where it hurts, and what to run when several agents share one host. `PRODUCT.md` §13–§14 record what the checks prove; this page is about their weight.

The incident behind it: several agents ran `loftdev lint` at once, `loftbox-vet` reached 4.0 GB RSS, the kernel killed Orca, and every agent died with it.

## Pain, by what it unblocks

| # | Pain | Evidence measured | Fix | Size | Lands in |
|---|---|---|---|---|---|
| 1 | `loftbox-vet` loads the whole tree into one process (`packages.LoadAllSyntax`, tests included) and runs the stock vet passes, staticcheck and `unused` over every package at once. One run is enough to OOM a shared host. | 596 MB for one package (`internal/shared/addr`, 306 lines); 1.49 GB for seven shared packages (1.7k lines); ~4 GB for the repo (the incident). `GOMEMLIMIT=2GiB` only moved the seven-package peak 1.49 → 1.43 GB and 1.28 → 2.03 s, because live ASTs dominate; 512 MiB reached 1.14 GB at 3.93 s. A soft Go limit cannot fix a live-heap problem. | Landed: `GOMEMLIMIT=2GiB` default in `loftdev lint`/`check`, overridable with `LOFTDEV_VET_MEMLIMIT`. Next: analyse in bounded batches (module, then package) with one process per batch, and stop retaining all syntax at once. | S now, M next | `cmd/loftdev/env.go`, `cmd/loftdev/lint.go`; next `lint/cmd/loftbox-vet/main.go` |
| 2 | No step durations. A slow run looks hung, and nobody knows whether vet, oxlint or one typecheck owns the time. | Before: `== loftbox-vet`, then silence; a single package `go vet` took 2.52 s and 182 MB while a full vet was the OOM. | Landed: `== step` plus `step: 12.3s`, and `== lint total` / `== check total`, on success and failure. | S | `cmd/loftdev/env.go`, `cmd/loftdev/lint.go`, `cmd/loftdev/check.go` |
| 3 | One-file Go change still runs oxlint and four typechecks; a web change still runs the whole vet. | `loftdev lint` always ran five JS steps plus vet; no flag reached a single half. `pnpm typecheck` exists for `agent`, `web/portal`, `web/admin`, `web/workspace`. | Landed: `loftdev lint --only go\|web`. `go` is vet only; `web` is oxlint plus typechecks. | S | `cmd/loftdev/lint.go` |
| 4 | `go test ./...` starts one test binary per CPU. On a 12-core host with 19 test packages in the main module, up to 12 run at once. | Sample packages: 148 MB (`internal/shared/...` member), 216 MB (`gateway`), 218 MB (`internal/host/portal`), 217 MB (`cmd/loftdev`). Twelve at ~215 MB is ~2.6 GB in test binaries alone, before vet or a Nix build. `-p 1` took the seven-package shared run 0.53 → 1.13 s and the lint module 2.93 → 7.98 s, with the same per-process peak and a lower aggregate. | Landed: `-p 1` on both `go test ./...` calls. | S | `cmd/loftdev/check.go` |
| 5 | Nothing runs the checks on a push. `.github/workflows` does not exist. | `find . -path ./.git -prune -o -name '*.yml' -print` finds no workflow; every gate depends on a developer remembering `loftdev check`. | Propose two jobs, below. Do not add this round. | M | `.github/workflows/check.yml` |
| 6 | Help is a usage dump. `--help` is an error, and flag commands end with `flag: help requested`. | `loftdev --help` prints the 12 usage lines and exits 2; `lint --help` exits 1 with one line; `deploy --help` prints flag defaults then `loftdev: flag: help requested`; `gen`/`secrets`/`status --help` print one usage line. The top-level list names `gen`, `deploy` and `secrets` but never says what they are for; `gen` exists only as `gen prices`. | Make `help` and `--help` exit 0, print one line of purpose per command, and point at `--only`, `gen`, `deploy` and `secrets`. | M | `cmd/loftdev/main.go` |
| 7 | `status` and `ssh` say what is wrong, not what to do. | A stopped VM prints `dev VM: stopped` and exits 0; `ssh` says `dev VM is not running`; an unhealthy portal returns `portal: dial tcp … connection refused`. None names `loftdev up` or `.lab/dev/vm.log`. | Add the next command to each message. `up` already names `/dev/kvm` and the log. | S | `cmd/loftdev/devvm.go` |
| 8 | A fresh checkout has no toolchain on `PATH`, and the docs start at `go build`. | `which go` fails outside the dev shell; `nix develop -c true` costs 0.45 s and 287 MB, so re-entry is not the problem. Fresh worktree has no `node_modules`; `pnpmInstalled` probes each package, so the first lint can run an install in `agent/`, `lint/oxlint/` and each `web/` app. One `pnpm --dir web install` would serve all web apps because they are one workspace. | Say `nix develop` first, then build once into `.lab/bin/loftdev`. Use `lint --only` inside the shell. Key the web install on `web/node_modules` once instead of probing each app. | S | `docs/infra/devex.md`, `README.md` (next round), `cmd/loftdev/lint.go` |
| 9 | No package-scoped Go test verb; `check --fast` does not exist. | `loftdev check` is all or nothing; a Go package change still needs the full Nix and gateway tail. | Add `loftdev test <pkg>` (`go test -p 1 <pkg>`) and `check --fast` (lint, self-tests, `go test -p 1`, no Nix). | M | `cmd/loftdev/main.go`, `cmd/loftdev/check.go` |
| 10 | No hard memory ceiling for one step; GOMEMLIMIT is soft. | 512 MiB GOMEMLIMIT still peaked at 1.14 GB on seven packages. A per-step timeout would not have prevented the OOM; it would only have killed a slow run. | Run the check in a cgroup with `MemoryMax`, or cap the runner, once CI exists. Keep one full run per host until then. | L | `cmd/loftdev` plus CI |
| 11 | `web/` docs and `AGENTS.md` claim lint covers less than it does. | The code typechecks and tests `agent`, `web/portal`, `web/admin`, `web/workspace`; three docs said `agent` plus `web/workspace` only, and `tooling.md` said lint skips `web/`. | Corrected this round. | S | `AGENTS.md`, `docs/infra/{tooling,lint,verification}.md` |

## What one full run costs

Measured on this checkout, one process at a time, with a warm Go build cache:

| Step | Wall | Peak RSS | Note |
|---|---|---|---|
| `nix develop -c true` | 0.45 s | 287 MB | re-entry only |
| `go build ./cmd/loftdev` | 1.1 s | 275 MB | warm cache |
| `go build ./lint/cmd/loftbox-vet` | 1.5 s | 318 MB | warm cache |
| `go vet ./cmd/loftdev/` | 2.5 s | 182 MB | one package |
| `go test -count=1 ./cmd/loftdev/` | 0.7 s | 217 MB | one package |
| `loftbox-vet -sandbox -C` on one package | 1.0 s | 596 MB | 306 lines, tests included |
| `loftbox-vet -sandbox -C` on seven shared packages | 1.3 s | 1.49 GB | 1.7k lines, tests included |
| full `loftbox-vet` | minutes | ~4 GB | incident, not re-run here |

The seven-package number is the useful one: bytes grow with the loaded package graph, not with findings. The repo has 21 packages in the main module and 17 in the lint module, 136 non-fixture Go files and 26k lines. A single process over that graph is the 4 GB.

There is no package selector. `lint/cmd/loftbox-vet/main.go` walks every `go.mod` under `-C` and calls `packages.Load(cfg, "./...")` once per module, so `-C` chooses the repository root and the smallest real run is the whole main module or the whole lint module. `go run ./cmd/loftbox-vet` itself costs 318 MB and 1.5 s to build with a warm cache, then the numbers above. Before this page, no memory number was written down: `AGENTS.md` and `docs/infra/lint.md` recorded only the oxlint address-space trap.

## What one worker may safely run at once

This host has 15 GB, with 8 GB already used by agents and 7 GB available at audit time. Treat the full check as host-exclusive.

- **One full `loftdev lint` or `loftdev check` per host at a time.** `lint --only go` is still the full vet and counts as full. Queue it through the coordinator; do not let two workers start one "because it is only lint".
- **Safe beside another worker:** one-package `go vet` or `go test` (180–220 MB each), `go build` (~275 MB), `loftdev --help`, reading code. Keep it to a handful: four such commands still fit well under 1 GB.
- **One oxlint at a time.** The plugins reserve a large fixed address range; concurrent runs are the known panic and overcommit trap.
- **`go test -p 1` is the safe default.** It runs one test binary at a time (~500 MB worst measured) and avoids the ~2.6 GB of parallel binaries.
- **Do not run Nix builds beside a full check.** No measurement here fits under the round's budget; the repository guidance is one check per invocation and `max-jobs = 1`.
- **Before starting a full run**, check `free -g`: leave at least 5 GB available. If the host is already busy, use `lint --only web` (no vet) or a single-package test instead.

## CI shape

Three lines, not added this round:

- On every push, one cheap job on a cached runner: `loftdev lint --only go` and `loftdev lint --only web`, `GOMEMLIMIT=2GiB`, `-p 1`, a `concurrency` group that cancels older runs, and a 20-minute timeout.
- On `workflow_dispatch` or a `check-full` label, the expensive job: `loftdev check` with a Nix cache (`cachix` or `attic`), `max-jobs = 1`, and the same memory cap in a 8 GB container.
- Never a matrix over worktrees or packages that puts two `loftbox-vet` processes on one runner; split Go packages across jobs only after the vet is scoped.

## Measurements skipped

The round forbade the heavy path, so these were not run: full `loftdev lint`, `loftdev check`, `go test ./...`, `go test -race ./...`, any `nix build`, `nix develop -c .lab/bin/loftdev …`, a guest boot, and any real provider. The 4 GB vet figure is from the incident. The whole-repo vet, full oxlint, full typecheck, `pnpm install`, Nix check builds and the gateway e2e need to be measured alone, with `/usr/bin/time -v` and `ps` sampling for aggregate RSS, because GNU `time` reports the largest process, not the sum.
