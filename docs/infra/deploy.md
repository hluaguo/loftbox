# Deploy

Loftbox deploys to one x86_64 Linux machine with KVM that the operator reaches as root over SSH. `PRODUCT.md` §9–§11 records the behaviour; this page is the operator's view of `loftbox`.

## `init`

```bash
loftbox init -ssh root@203.0.113.10 -domain loft.example.com \
  -email ops@example.com -google-client-id <id> -ssh-allow 198.51.100.0/24 \
  -disk /dev/disk/by-id/<disk>
```

It writes `deploy/<name>/` (default name `prod`): a `flake.nix` that imports the host module with the SSH target profile, a `host.nix`, and `deploy.json`. Before it writes anything it runs three commands on the target over SSH: `test -c /dev/kvm`, `awk "/MemTotal/ {print int($2/1024)}" /proc/meminfo` (that number becomes `hostMemMiB`), and `ls /dev/disk/by-id` when `-disk` is omitted — which ends the run with the list and no files, so the install disk is always a second attempt. It then prints the OIDC redirect URI plus the IdP console steps. `-key` sets the operator's SSH public key; `-ssh-allow` is repeatable.

What `init` does not check, and what the first deploy therefore assumes: that the SSH login is root (nixos-anywhere and the disko layout both need it), that the machine boots UEFI, that systemd and nixpkgs on the target are new enough for the units the module generates, the real disk geometry against the 1 GiB ESP, 64 GiB root and remaining data partition, that DNS for both origins resolves to this machine, and that ports 80 and 443 are reachable for ACME. It also trusts `MemTotal` as the capacity input, and nothing compares `hostMemMiB` with the machine at runtime.

## Secrets

```bash
loftbox secrets set oidc-google        # value on stdin
loftbox secrets set provider-anthropic
```

The value is written straight to `/etc/loftbox/secrets/` on the target through `umask 077 && cat > … && mv`, so the file lands mode 0600 inside a 0700 directory. It never touches `deploy/`, git or the Nix store (P7). Names are `oidc-<provider>` and `provider-<name>` only. Every provider whose `clientSecretFile` sits in that directory — the default, `preset = "dex"` included — is loaded through `LoadCredential` and read from `/run/credentials/loftbox-portal.service/`, so a declared dex provider gets its secret through the same path as a Google one; a `*File` outside that directory is read by the portal directly, which is how sops-nix or agenix supply it.

Generated secrets (`gateway-admin.token`, `egress-policy.token`, `egress-identity.key`) are created by `loftbox-secrets.service` only when they are missing, so deleting one rotates it. Rotation invalidates live sessions and egress tokens.

## `deploy` and `rollback`

`deploy` is idempotent. On the first run it kexecs the target into a pinned NixOS installer through nixos-anywhere, partitions with disko (never reformatting a disk labelled `loftbox-data`), installs, and reboots. The switch from install to rebuild is `test -d /etc/loftbox`, so a first install that died before that directory existed leaves a host with a `loftbox-data` partition that the next run refuses to reformat and cannot rebuild. `loftbox deploy -force -reason "<why>"` is the way out: it may only be used with a reason, the reason is printed before the install, and it changes nothing else — the rebuild path, the disk-label check's other behaviour and the TLS probes are the same. Without `-reason` the flag is refused with `deploy -force needs -reason: it reformats the disk labelled loftbox-data, which destroys every tenant volume on it, so the run has to print why. Nothing was done`, and nothing is run. Later runs are `nix run --inputs-from . nixpkgs#nixos-rebuild -- switch --flake deploy/<name>#host --target-host <host> --build-host <host>`: the flake is evaluated in this checkout, the derivation is copied to the target and built there, so the target needs the build space and this checkout needs no Linux builder.

Either way it finishes only when `https://<domain>/healthz` answers 200 and `https://ws.<domain>/_loftbox/enter` answers 302 over TLS: the first proves the portal is up, the second proves Caddy's `/_loftbox/*` route reaches the portal on the second hostname, and neither needs a session or changes state. The statuses are exact — a 403 from `forward_auth` on that path is a failure, not a success — and each probe polls every two seconds for ten minutes.

`rollback` runs `/run/current-system/sw/bin/nixos-rebuild switch --rollback` on the target, which is `nix-env --rollback` on the `system` profile followed by an activation of that generation. The activation installs the bootloader for the generation it activates before it restarts any unit, so the systemd-boot default entry follows the rollback.

The ESP is 1 GiB and holds a kernel plus its initrd per generation: 13.0 MiB for `bzImage` and 21–27 MiB for the initrd on a stock host, so about 40 MiB per generation. `boot.loader.systemd-boot.configurationLimit` is therefore 10, which is 400 MiB of the 1024, and the target profile asserts `configurationLimit * 40 <= <ESP in MiB>` (`nix/modules/targets/ssh.nix` reads the ESP size from the disko partition it writes), so a larger limit or a smaller ESP fails `nix eval` instead of filling `/boot` on a later switch. Generations past the tenth stay in the store until it is garbage collected, so a rollback to an older one still works; the menu only lists the last ten.

A switch whose activation fails has already made the new generation the profile and the bootloader default, so a reboot lands on it again; the previous generation is still in the menu, and `rollback` or the menu is the way back. Neither touches running tenants: `microvm@slot-N` carries `X-RestartIfChanged=false`, so a slot keeps running on the guest closure it booted and picks up the new one when the portal stops and restarts it.

Backups are the operator's responsibility: the data disk holds `portal.db`, `gateway/gateway.db`, the egress audit, and one `state.img` per tenant.

## Dev host VM

```bash
loftdev up        # boot the qemu-vm from examples/dev.nix
loftdev up --deepseek # boot the same workspace VM with live DeepSeek Flash
loftdev status    # dev VM pid, URLs, host units, microvm@* slots, /healthz
loftdev ssh <cmd> # run a command in the VM
loftdev down      # power off, then kill if it lingers
```

`up` needs `/dev/kvm` and keeps its pid in `.lab/`. It returns with the portal at `http://portal.loftbox.localhost:8080`, the admin UI at `http://portal.loftbox.localhost:8080/admin/` and the workspace at `http://ws.loftbox.localhost:8080`, and `status` repeats the same block with the six host units and the `microvm@slot-*` slots. Both print the same sign-in line and, when the host itself cannot resolve `portal.loftbox.localhost` or `ws.loftbox.localhost`, the two `/etc/hosts` lines to add: Chromium maps `*.localhost` on its own, curl and `getent` go through the resolver. Resolution is a `net.LookupHost` check that never fails the command, so on a host with systemd-resolved (which answers `*.localhost` with `127.0.0.1`) the advice does not appear.

The dev VM runs Dex with `admin`, `alice`, `bob` and `carol` at `@loftbox.test` (plus `outsider@outside.test` to test refusal) and a stub provider, so the whole product is exercisable without a provider key. Plain `up` is offline even if `.dev.env` contains a real key.

To test the actual workspace with real inference, put `DEEPSEEK_API_KEY=<your key>` in the ignored repository-root `.dev.env` (mode 0600) and use:

```bash
loftdev down
loftdev up --deepseek
```

The flag selects `nixosConfigurations.dev-deepseek` without changing `examples/dev.nix`. Missing, empty or malformed credentials fail before the VM is built. After SSH is ready, the key travels over stdin into `/run/loftdev/provider-deepseek` on the dev host, a root-only volatile file. The host gateway loads it through systemd credentials; neither Nix nor the tenant guests receive the upstream key. The portal starts only after the gateway has enabled `deepseek-flash` as the first default and added it to all existing keys of the dev gateway. Other available models, limits, account state and the VM disk are retained. Sign in as Alice or another demo account and start a new Loft task with `deepseek-flash`. Requests to it are real and billed. The stub models remain available for scripted checks. `loftdev down` clears the live runtime credential, and the next plain `loftdev up` is offline again; both modes share the same workspace files and task history. No manual admin setup is needed.

`.lab/` and `.lab-ssh/` are ignored, generated, and never committed. Neither is anything under `deploy/` with a secret in it.
