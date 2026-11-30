# Verification

Two commands: `loftdev check` runs everything that needs no host, and `loftdev check host` runs the end-to-end assertions against a live one; `loftdev check --fast` is the short form of the first. `PRODUCT.md` §14 lists what the host run asserts.

## `loftdev check`

In order: lint ([lint.md](lint.md)), the lint rule self-tests (the `lint/` module's Go tests plus the `loft-oxlint` fixtures), `go test -p 1 ./...`, `pnpm test` in `agent/`, `web/portal`, `web/admin` and `web/workspace`, the pi-ai and `prices.json` pin, the gateway end-to-end test (pi-ai against the gateway on all three served formats, using the stub provider), then the Nix checks: build every `checks.<system>` and evaluate every host configuration. Each step prints its duration, then the total.

Run it before finishing any change. It does not touch KVM. Nothing else runs it: there is no CI on this repository, so the gate is local ([devex.md](devex.md)).

## `loftdev check --fast`

Runs `lint --only go`, `lint --only web`, the lint rule self-tests, `go test -p 1 ./...` and the four app test suites, then stops. When Nix is on `PATH` it also runs `nix build .#loftbox-vet --no-link`, which proves the vet `vendorHash` and the lint module's dependency set ([nix.md](nix.md)). It prints the steps it skipped and why: the pi-ai pin, the gateway end-to-end test and the rest of the Nix checks. Use it while iterating; the full `loftdev check` is still the one that proves a change is ready.

## Browser layout regression

For workspace UI changes, also run `LOFTBOX_CHROMIUM=google-chrome pnpm --dir web/workspace test:browser` (or set the executable to your installed Chromium). The test uses the actual app and repository fixtures in headless Chromium, verifies 1440/1280/1100/1024 px control geometry (including concurrent Stop and Queue), resizer minima, idle motion, file refresh focus, and keyboard navigation. It needs no guest, extra browser library, or provider credentials.

## `loftdev check host`

Run against a running dev VM or a deployment, with `--real` to include the assertions that need a live provider. It covers what unit tests cannot: isolation between two tenants, header stripping, the origin boundary, guest egress refusals, guest loopback, agent turns through `/acp/ws`, agent policy and egress identities, the per-slot user boundary (each bound slot's unit reports its own user, and one slot's user, another slot's user and the shared `microvm` user read that slot's `loftd.key` as their identities allow), budgets, admission and suspend, slot queueing and data survival, computer use through a stock Cua client, and the desktop viewer's RFB handshake through `/desktop/ws` on the real Xvnc (which speaks 3.3, not 3.8).

It lives in `cmd/loftdev/check_host.go` and nothing automates it, so it is the part of verification most likely to rot.

## When to run what

| Change | Run |
|---|---|
| Anything | `loftdev check` |
| Iterating, or no Nix access | `loftdev check --fast` |
| One Go package or app | `loftdev test <pkg>` ([tooling.md](tooling.md)) |
| Guest-visible: `loftd`, guest module, setup, gate, agent | `loftdev up`, then `/status` on the guest, then `loftdev check host` |
| Portal, gateway, egress, deployment | `loftdev up`, then `loftdev check host` |
| `web/` | `loftdev lint --only web` for typecheck, `loftdev check` for tests; `pnpm --filter @loftbox/workspace dev` from `web/` to iterate in a browser ([tooling.md](tooling.md)) |

## Probes the audits added

`loftdev check host` covers most of what a boot proves. These are the extra observations from the
November audits that need a live guest or host, each with the expected result. Run them after
`loftdev up` and `/status`.

```text
loftdev ssh 'nft list chain inet loft output | sed -n "1,5p"'
     oif lo tcp dport 8000 meta skuid != 901 drop  must come before
     ct state established,related accept

loftdev ssh 'setpriv --reuid 901 --regid 901 --clear-groups curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8000/status'
     200  the Cua server is alive and loftd's uid may reach it

loftdev ssh 'setpriv --reuid $(id -u loft) --regid $(id -g loft) --clear-groups curl -sS -m2 http://127.0.0.1:8000/status'
     curl: (7) Couldn't connect to server  the same request refused for another uid

loftdev ssh 'df -h /tmp /run | tail -2; journalctl --disk-usage; ss -xl | grep -c loft'
     tmpfs sizes are the 1024 MiB in the guest module, the journal is capped, and each
     loft-* socket carries MaxConnections rather than accepting without a bound

nix build .#nixosConfigurations.dev.config.system.build.toplevel && nix path-info -Sh ./result
     the closure size of the guest's configuration, which no worker could measure without
     realising it

loftdev ssh 'mount | grep -c /run/loft/vault; ls -ld /var/lib/loft/vault'
     one mounted vault per signed-in agent, containers 0600 root in a 0711 root directory
```

The per-slot boundary from `docs/architecture/tenancy.md` is a boot check because it is a kernel
permission, not an assertion. While two tenants are bound, `loftdev check host` reads one bound
slot's `loftd.key` as three identities, and asserts `systemctl show -p User` on each bound
`microvm@slot-<n>.service`. It runs inside the agent-policy step, which rebinds both tenants, before
that step restores the policy. A regression fails with `slot 1 (loftbox-slot-1) read slot 0's key
/var/lib/loftbox/slots/0/config/loftd.key: the per-slot user boundary regressed`; a slot whose unit
is not loaded is skipped with the reason instead of passing. Each identity runs with
`setpriv --init-groups`, not `--clear-groups`: `slots/<n>` is `2750 loftbox-portal:loftbox-vm` and
the slot user's `loftbox-vm` membership is what lets it search that parent, so a cleared-group
identity is refused at `slots/<n>` and proves nothing about the key. To reproduce one identity by
hand:

```text
loftdev ssh 'setpriv --reuid loftbox-slot-1 --regid loftbox-slot-1 --init-groups cat /var/lib/loftbox/slots/0/config/loftd.key; echo $?'
     Permission denied, exit 1  while slot 0 is bound; the other slot's user still searches
     slots/0 through loftbox-vm, so what refuses it is the config directory and the key
```

The tenant volume stays readable across slots (`0660 loftbox-vm`) and is recorded as the next
finding in `docs/architecture/tenancy.md`; everything else about a bound slot is now per-slot.
