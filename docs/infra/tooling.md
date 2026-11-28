# Tooling

`loftdev` (`cmd/loftdev`) is the only dev and ops tool. There are no shell scripts in the repo, and `loftbox-vet` bans new ones.

## Commands

| Command | Does |
|---|---|
| `lint [--only go\|web]` | `loftbox-vet`, `loft-oxlint`, typecheck of `agent/`, `web/portal`, `web/admin` and `web/workspace`; `--only go` is vet only, `--only web` is oxlint and typechecks ([lint.md](lint.md)) |
| `check [--fast] [host [-real]]` | Everything in [verification.md](verification.md); `--fast` stops before the pi-ai pin and gateway e2e, builds `.#loftbox-vet` when Nix is present, and skips the rest of the Nix checks |
| `test <go package\|app>...` | run `go test -p 1` for a Go package, or `pnpm test` for `agent`, `portal`, `admin` or `workspace`; each target prints its own timing |
| `gen prices -from <pi-ai dir> [-check]` | regenerate `gateway/prices.json`, or verify it matches the pinned pi-ai |
| `slots [-n N]` | print the slot table (TAP name, host and guest IP, MAC, hostfwd) for N slots |
| `up`, `status`, `ssh <cmd>`, `down` | the dev host VM ([deploy.md](deploy.md)) |
| `init`, `deploy`, `rollback` | deployment ([deploy.md](deploy.md)) |
| `secrets set <name>` | write a secret to the target over SSH ([deploy.md](deploy.md)) |

Inside `nix develop`, build the tool once per checkout:

```bash
nix develop
go build -o .lab/bin/loftdev ./cmd/loftdev
```

The dev shell provides Go 1.27, Node 24 and pnpm 12, which is everything the commands need. In a fresh shell `go` is not on `PATH`, which is the first thing a newcomer hits.

## Environment

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- `loftdev lint` and `check` run `pnpm install --frozen-lockfile` in `agent/`, `lint/oxlint/` and each `web/` app when that package's `node_modules` is missing.
- `loftdev lint` runs `loftbox-vet` with `GOMEMLIMIT=2GiB` and batches of 4 packages; set `LOFTDEV_VET_MEMLIMIT` (for example `512MiB`, or `off`) and `LOFTDEV_VET_BATCH` to change them. The limit is soft: see the memory section in [devex.md](devex.md).
- `loftdev help`, `loftdev --help` and `loftdev help <command>` exit 0; `loftdev <command> --help` prints that command's purpose.

## Targeted tests

`loftdev test` takes one or more targets. A Go target accepts a package path with or without `./` or `loftbox/`, so `gateway`, `./gateway` and `loftbox/gateway` are the same package. An app target is `agent`, `portal`, `admin` or `workspace` (or its `web/` path). Every target runs alone with `go test -p 1` or `pnpm test`, and prints `== <target>` plus its duration and a total.

```bash
loftdev test ./gateway internal/shared/addr
loftdev test workspace
```

## Web apps

`loftdev lint` typechecks `agent/`, `web/portal`, `web/admin` and `web/workspace`, and `loftdev check` also runs each app's tests. To iterate in a browser, run the app's dev server from `web/`:

```bash
pnpm --dir web install --frozen-lockfile
pnpm --filter @loftbox/workspace dev
```

`loft-oxlint` covers the whole tree, so a `web/` change needs `loftdev lint --only web`.
