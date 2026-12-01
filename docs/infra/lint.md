# Lint

Lint is the first gate, and a fix that recurs becomes a rule. Both linters fail closed: there are no inline suppressions, and every exemption lives in one file. `PRODUCT.md` §13 lists the analyzers and rules as they stand; this page is how to run them and how to add one.

## Order

`loftdev lint` runs `loftbox-vet ./...` → `loft-oxlint web/ agent/ claude/ codex/` → typecheck of `agent/`, `claude/`, `codex/`, the four web apps and `web/e2e`. The Go analyzer includes the `browser` build tag so its rules apply to the opt-in fixture binaries, without executing them. `loftdev lint --only go` runs only the vet; `--only web` runs oxlint and the typechecks. `loftdev check` adds the lint rule self-tests, then the Go, agent, claude, codex, web, Playwright, gateway and Nix checks ([verification.md](verification.md)). Playwright specs and fixture orchestration run in Node, so `web/e2e/test/` may import Node builtins; browser app source and component tests still cannot. The rule fixtures pin that distinction and prevent the browser suite from importing another app's internals.

In Nix, every Go derivation runs `loftbox-vet -sandbox -C .` before `go test`, so a finding fails the build that produced it. `lint/` is its own module and source filter: editing a rule does not rebuild the guest.

## `loftbox-vet`

`lint/cmd/loftbox-vet` is a `multichecker`: the stock `go vet` passes, staticcheck with `ST1000` and `ST1020`–`ST1022` off (comments are banned), and the first-party analyzers in `lint/vet/`. `PRODUCT.md` §13.2 lists what each one bans.

Notable ones, because they shape the code more than they catch bugs:

- `nocomments` bans every comment except `//go:build`, `//go:embed` and `// Code generated … DO NOT EDIT.`. If a comment feels necessary, rename, split or delete instead.
- `boundaries` keeps `internal/host` and `internal/guest` from importing each other, and keeps `gateway/` dependent only on itself and `internal/shared`.
- `listenaddr` and `httpclient` force listeners and clients through `internal/shared/addr` and `internal/shared/httpx`, so timeouts and bind addresses are consistent.
- `confinedfs` keeps `loftd` from calling `os` file functions on request input; everything goes through `internal/shared/confined`.
- `gofmt` fails a file `gofmt` would change, so formatting needs no separate step.
- `ctxflow`, `nosleep`, `nofatal`, `errwrap`, `testskip` remove the usual escape hatches.

The exemption file is also checked here: a stale entry, a glob, a count over `budget`, or a `budget` higher than on `main` fails the run.

## `loft-oxlint`

`lint/oxlint` wraps oxlint with the `correctness` and `suspicious` categories as errors, `eslint-plugin-solid`, `@interfere/landmines` for test hygiene, and the `loftbox-guard` plugin. `run.mjs` is the entry point, `loftbox-guard.mjs` holds the rules, and `test-rules.mjs` holds their fixtures, run by `loftdev check`.

- Everywhere: `loftbox-guard/no-comments`, `no-cross-boundary-import`, and the `landmines` rules (no fixed sleeps, no silent catches, no conditional expects, no test doubles).
- `web/`: Solid reactivity rules, `no-raw-effect`, `no-direct-fetch-in-ui`, `no-unsafe-dom-html`, and `no-raw-colors`, which confines raw colours in TypeScript and JSX to `web/shared/src/theme`. `no-static-file-input-value` rejects a literal `value={[]}` on the UI SDK `FileInput` in source, including aliased imports; controlled pickers must commit their selection, or use an uncontrolled picker.
- `web/workspace/src/`: `no-raw-workspace-storage` confines direct browser storage access to the tenant-scoped `state/storage.ts` module; it checks global references, not local names or test fixtures.
- `agent/`, `claude/` and `codex/`: `no-unconfined-fs` (`node:fs` only through `src/confined`), `no-child-process` (outside `agent/src/tools/shell`, `claude/src/process.ts` and `codex/src/process.ts`), `no-provider-literal` (models only from `LOFT_MODELS_FILE`; only `catalog.ts` reads pi-ai's `providers/*.models`), and `no-unbounded-fetch` (network calls carry an `AbortSignal` timeout).

## Adding a rule

- Go: a package under `lint/vet/<name>` exporting `Analyzer`, a `testdata/src/...` fixture pair, and one line in `lint/cmd/loftbox-vet/analyzers.go`. The list of known rule names is derived from the analyzers, so nothing else needs updating.
- Web or agent: a rule in `lint/oxlint/loftbox-guard.mjs`, a fixture case in `lint/oxlint/test-rules.mjs`, and the scope entry in `oxlintrc.json`.

## Exemptions

`lint/exemptions.json` is the only way to turn a rule off: `{ "budget": 0, "exemptions": [] }`, where each entry is `{rule, path, reason}` and covers one file. `oxlint:<plugin>/<rule>` entries belong to `loft-oxlint`. The budget can only go down, and the check compares against `main`.

## Traps

The oxlint JS plugins reserve a large fixed address range; on a Linux box with little RAM and heuristic overcommit they panic in `oxc_allocator`. Give the process more memory or set `vm.overcommit_memory=1`.

`loftbox-vet` loads one package's syntax at a time through staticcheck's cached runner, in batches of `-batch` packages (default 64). A cold run over the whole repo peaks at about 1 GB and takes 14 s at any batch size; a run with nothing changed takes 0.5 s, against 4.1 s at the earlier batch of 4, because each batch lists its packages again. One package is 217 MB. `loftdev lint` sets `GOMEMLIMIT=2GiB` by default (`LOFTDEV_VET_MEMLIMIT` overrides it) and `LOFTDEV_VET_BATCH` sets the batch size; the soft limit is a backstop, and one full run per host stays the rule ([devex.md](devex.md)).
