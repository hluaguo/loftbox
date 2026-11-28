# Verification

Two commands: `loftdev check` runs everything that needs no host, and `loftdev check host` runs the end-to-end assertions against a live one. `PRODUCT.md` §14 lists what the host run asserts.

## `loftdev check`

In order: lint ([lint.md](lint.md)), the lint rule self-tests (the `lint/` module's Go tests plus the `loft-oxlint` fixtures), `go test ./...`, the agent's `pnpm test`, the workspace's `pnpm test`, the pi-ai and `prices.json` pin, the gateway end-to-end test (pi-ai against the gateway on all three served formats, using the stub provider), then the Nix checks: build every `checks.<system>` and evaluate every host configuration.

Run it before finishing any change. It does not touch KVM.

## `loftdev check host`

Run against a running dev VM or a deployment, with `--real` to include the assertions that need a live provider. It covers what unit tests cannot: isolation between two tenants, header stripping, the origin boundary, guest egress refusals, guest loopback, agent turns through `/acp/ws`, agent policy and egress identities, budgets, admission and suspend, slot queueing and data survival, and computer use through a stock Cua client.

It lives in `cmd/loftdev/check_host.go` and nothing automates it, so it is the part of verification most likely to rot.

## When to run what

| Change | Run |
|---|---|
| Anything | `loftdev check` |
| Guest-visible: `loftd`, guest module, setup, gate, agent | `loftdev up`, then `/status` on the guest, then `loftdev check host` |
| Portal, gateway, egress, deployment | `loftdev up`, then `loftdev check host` |
| `web/` | `loftdev lint` and `loftdev check` for typecheck and tests; `pnpm --filter @loftbox/workspace dev` from `web/` to iterate in a browser ([tooling.md](tooling.md)) |
