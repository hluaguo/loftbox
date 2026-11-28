# Verification

Two commands: `loftdev check` runs everything that needs no host, and `loftdev check host` runs the end-to-end assertions against a live one. `PRODUCT.md` §14 lists what the host run asserts.

## `loftdev check`

In order: lint ([lint.md](lint.md)), the lint rule self-tests (the `lint/` module's Go tests plus the `loft-oxlint` fixtures), `go test -p 1 ./...`, `pnpm test` in `agent/`, `web/portal`, `web/admin` and `web/workspace`, the pi-ai and `prices.json` pin, the gateway end-to-end test (pi-ai against the gateway on all three served formats, using the stub provider), then the Nix checks: build every `checks.<system>` and evaluate every host configuration. Each step prints its duration, then the total.

Run it before finishing any change. It does not touch KVM. CI runs the two lint halves on every push and this full command on `workflow_dispatch` or the `check-full` label ([devex.md](devex.md)).

## `loftdev check host`

Run against a running dev VM or a deployment, with `--real` to include the assertions that need a live provider. It covers what unit tests cannot: isolation between two tenants, header stripping, the origin boundary, guest egress refusals, guest loopback, agent turns through `/acp/ws`, agent policy and egress identities, budgets, admission and suspend, slot queueing and data survival, and computer use through a stock Cua client.

It lives in `cmd/loftdev/check_host.go` and nothing automates it, so it is the part of verification most likely to rot.

## When to run what

| Change | Run |
|---|---|
| Anything | `loftdev check` |
| Guest-visible: `loftd`, guest module, setup, gate, agent | `loftdev up`, then `/status` on the guest, then `loftdev check host` |
| Portal, gateway, egress, deployment | `loftdev up`, then `loftdev check host` |
| `web/` | `loftdev lint --only web` for typecheck, `loftdev check` for tests; `pnpm --filter @loftbox/workspace dev` from `web/` to iterate in a browser ([tooling.md](tooling.md)) |
