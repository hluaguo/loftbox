# Deploy

Loftbox deploys to one x86_64 Linux machine with KVM that the operator reaches as root over SSH. `PRODUCT.md` §9–§11 records the behaviour; this page is the operator's view of `loftdev`.

## `init`

```bash
loftdev init -ssh root@203.0.113.10 -domain loft.example.com \
  -email ops@example.com -google-client-id <id> -ssh-allow 198.51.100.0/24 \
  -disk /dev/disk/by-id/<disk>
```

It writes `deploy/<name>/` (default name `prod`): a `flake.nix` that imports the host module with the SSH target profile, a `host.nix`, and `deploy.json`. Before it writes anything it runs three commands on the target over SSH: `test -c /dev/kvm`, `awk "/MemTotal/ {print int($2/1024)}" /proc/meminfo` (that number becomes `hostMemMiB`), and `ls /dev/disk/by-id` when `-disk` is omitted — which ends the run with the list and no files, so the install disk is always a second attempt. It then prints the OIDC redirect URI plus the IdP console steps. `-key` sets the operator's SSH public key; `-ssh-allow` is repeatable.

What `init` does not check, and what the first deploy therefore assumes: that the SSH login is root (nixos-anywhere and the disko layout both need it), that the machine boots UEFI, that systemd and nixpkgs on the target are new enough for the units the module generates, the real disk geometry against the 1 GiB ESP, 64 GiB root and remaining data partition, that DNS for both origins resolves to this machine, and that ports 80 and 443 are reachable for ACME. It also trusts `MemTotal` as the capacity input, and nothing compares `hostMemMiB` with the machine at runtime.

## Secrets

```bash
loftdev secrets set oidc-google        # value on stdin
loftdev secrets set provider-anthropic
```

The value is written straight to `/etc/loftbox/secrets/` on the target through `umask 077 && cat > … && mv`, so the file lands mode 0600 inside a 0700 directory. It never touches `deploy/`, git or the Nix store (P7). Names are `oidc-<provider>` and `provider-<name>` only, and the host module also accepts a `*File` option for each secret, so sops-nix or agenix can supply them instead.

Generated secrets (`gateway-admin.token`, `egress-policy.token`, `egress-identity.key`) are created by `loftbox-secrets.service` only when they are missing, so deleting one rotates it. Rotation invalidates live sessions and egress tokens.

## `deploy` and `rollback`

`deploy` is idempotent. On the first run it kexecs the target into a pinned NixOS installer through nixos-anywhere, partitions with disko (never reformatting a disk labelled `loftbox-data`), installs, and reboots. The switch from install to rebuild is `test -d /etc/loftbox`, so a first install that died before that directory existed leaves a host with a `loftbox-data` partition that the next run refuses to reformat and cannot rebuild; recover it by hand. Later runs are `nix run --inputs-from . nixpkgs#nixos-rebuild -- switch --flake deploy/<name>#host --target-host <host> --build-host <host>`: the flake is evaluated in this checkout, the derivation is copied to the target and built there, so the target needs the build space and this checkout needs no Linux builder.

Either way it finishes only when `https://<domain>/healthz` answers 200 and `https://ws.<domain>/_loftbox/enter` answers 302 over TLS: the first proves the portal is up, the second proves Caddy's `/_loftbox/*` route reaches the portal on the second hostname, and neither needs a session or changes state. The statuses are exact — a 403 from `forward_auth` on that path is a failure, not a success — and each probe polls every two seconds for ten minutes.

`rollback` runs `/run/current-system/sw/bin/nixos-rebuild switch --rollback` on the target, which is `nix-env --rollback` on the `system` profile followed by an activation of that generation. The activation installs the bootloader for the generation it activates before it restarts any unit, so the systemd-boot default entry follows the rollback. `boot.loader.systemd-boot.configurationLimit` is unset, so nothing prunes entries: every generation stays in the menu (a kernel and initrd, about 40 MiB, per generation, against the 1 GiB ESP) until the store is garbage collected.

A switch whose activation fails has already made the new generation the profile and the bootloader default, so a reboot lands on it again; the previous generation is still in the menu, and `rollback` or the menu is the way back. Neither touches running tenants: `microvm@slot-N` carries `X-RestartIfChanged=false`, so a slot keeps running on the guest closure it booted and picks up the new one when the portal stops and restarts it.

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
