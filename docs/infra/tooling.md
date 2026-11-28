# Tooling

`loftdev` (`cmd/loftdev`) is the only dev and ops tool. There are no shell scripts in the repo, and `loftbox-vet` bans new ones.

## Commands

| Command | Does |
|---|---|
| `lint` | `loftbox-vet`, `loft-oxlint`, typecheck of `agent/` and `web/workspace` ([lint.md](lint.md)) |
| `check [host [-real]]` | Everything in [verification.md](verification.md) |
| `gen prices -from <pi-ai dir> [-check]` | regenerate `gateway/prices.json`, or verify it matches the pinned pi-ai |
| `slots [-n N]` | print the slot table (TAP name, host and guest IP, MAC, hostfwd) for N slots |
| `up`, `status`, `ssh <cmd>`, `down` | the dev host VM ([deploy.md](deploy.md)) |
| `init`, `deploy`, `rollback` | deployment ([deploy.md](deploy.md)) |
| `secrets set <name>` | write a secret to the target over SSH ([deploy.md](deploy.md)) |

Build the tool once per checkout:

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
```

With flakes available, `nix develop` gives Go, Node 24 and pnpm 12, which is everything the commands need.

## Environment

- `LOFTDEV_NIX` wraps every `nix` call, e.g. `LOFTDEV_NIX="podman exec -w /src <container> nix"` when Nix runs in a container.
- `loftdev lint` and `check` run `pnpm install --frozen-lockfile` in `agent/` and `lint/oxlint/` when `node_modules` is missing.

## Web prototype

`loftdev lint` and `check` skip `web/`, so check the prototype by hand:

```bash
pnpm --dir web install --frozen-lockfile
pnpm --dir web/workspace run typecheck
pnpm --dir web/workspace test
```

`web/` is still oxlinted, because `loft-oxlint` runs over the whole tree.
