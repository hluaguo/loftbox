# Deploy

Loftbox deploys to one x86_64 Linux machine with KVM that the operator reaches as root over SSH. `PRODUCT.md` §9–§11 records the behaviour; this page is the operator's view of `loftdev`.

## `init`

```bash
loftdev init -ssh root@203.0.113.10 -domain loft.example.com \
  -email ops@example.com -google-client-id <id> -ssh-allow 198.51.100.0/24 \
  -disk /dev/disk/by-id/<disk>
```

It writes `deploy/<name>/` (default name `prod`): a `flake.nix` that imports the host module with the SSH target profile, a `host.nix`, and `deploy.json`. It checks the target over SSH first, lists disks when `-disk` is omitted, and prints the OIDC redirect URI plus the IdP console steps. `-key` sets the operator's SSH public key; `-ssh-allow` is repeatable.

## Secrets

```bash
loftdev secrets set oidc-google        # value on stdin
loftdev secrets set provider-anthropic
```

The value is written straight to `/etc/loftbox/secrets/` on the target, mode 0700. It never touches `deploy/`, git or the Nix store (P7). Names are `oidc-<provider>` and `provider-<name>` only, and the host module also accepts a `*File` option for each secret, so sops-nix or agenix can supply them instead.

Generated secrets (`gateway-admin.token`, `egress-policy.token`, `egress-identity.key`) are created by `loftbox-secrets.service` only when they are missing, so deleting one rotates it. Rotation invalidates live sessions and egress tokens.

## `deploy` and `rollback`

`deploy` is idempotent. On the first run it kexecs the target into a pinned NixOS installer through nixos-anywhere, partitions with disko (never reformatting a disk labelled `loftbox-data`), installs, and reboots. Later runs are `nixos-rebuild switch` against the target. Either way it finishes only when the portal's `/healthz` and the workspace origin's `/_loftbox/enter` answer over TLS: the first proves the portal is up, the second proves Caddy's `/_loftbox/*` route to the portal on the second hostname, and neither needs a session or changes state.

`rollback` switches the target to its previous generation.

Backups are the operator's responsibility: the data disk holds `portal.db`, `gateway/gateway.db`, the egress audit, and one `state.img` per tenant.

## Dev host VM

```bash
loftdev up        # boot the qemu-vm from examples/dev.nix
loftdev status    # dev VM pid, host units, microvm@* slots
loftdev ssh <cmd> # run a command in the VM
loftdev down      # power off, then kill if it lingers
```

`up` needs `/dev/kvm` and keeps its pid in `.lab/`. The dev VM runs Dex with `admin`, `alice`, `bob` and `carol` at `@loftbox.test` (plus `outsider@outside.test` to test refusal) and a stub provider, so the whole product is exercisable without a provider key.

`.lab/` and `.lab-ssh/` are ignored, generated, and never committed. Neither is anything under `deploy/` with a secret in it.
