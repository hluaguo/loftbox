# Tenancy

What separates one tenant's host-side state from another's on the shared host, and the change that closed the one gap left in it: while a slot is bound, every process in group `loftbox-vm` could read the bound tenant's credentials. Each slot's QEMU now runs as its own user, `loftbox-slot-<n>`, and the config share is a `2770 loftbox-portal:loftbox-slot-<n>` directory instead of a symlink into the tenant. The behaviour is `PRODUCT.md` §1 (P1–P4), §4 and §5; the guest side of the isolation is [guest.md](guest.md), the network side [network.md](network.md).

The page keeps its shape as the record of the decision: §1 the finding, §2 the constraints it was written against and what they read now, §3 the candidates and why C1, §4 what the diff became, §5 the demonstrations red then green, §6 what only a booted host can answer.

## 1. The finding

| | |
|---|---|
| Who ran as `loftbox-vm` | `microvm` (the user every slot's QEMU ran as), `loftbox-egress` (`SupplementaryGroups`), `loftbox-portal` (`Group = "loftbox-vm"`). Evidence in §2. |
| What they could reach | `slots/<n>/config` was a symlink to `tenants/<T>/config`, a 0750 `loftbox-portal:loftbox-vm` directory holding five files at 0640: `identity.json`, `models.json`, `agents.json`, plus `gateway.env` and `loftd.key` while the tenant was bound. Any group member could open all five for every bound tenant. |
| What one read bought | `loftd.key` plus the tenant id from `identity.json` is the whole authentication for `loftd` on `127.0.0.1:13080+n`: files, the agent over `/acp/ws`, the desktop, the terminal (`internal/guest/loftd/server.go:64`, `/auth` hands the same key to Caddy at `internal/host/portal/server.go:580`). `gateway.env` is the tenant's gateway key, so it is the tenant's budget. |
| Why the release-time delete did not cover this | `releaseLocked` called `stripTenantSecrets` *after* the unit stopped (`internal/host/portal/lifecycle.go:414`). The window the finding is about is the bound one, which is exactly when the VM is running and the hostfwd port is open. Deleting on release shrank the exposure to bound slots; it did not close it. |
| What the other side already checked | The guest verifies that the share it mounts names its own slot: `setup` derives the slot from the NIC MAC and refuses a share whose `identity.json` disagrees (`internal/guest/setup/setup.go:108`, `:379`). The host verified nothing about who may open that directory. |

The fix removes the class, not only the two files: `identity.json`, `models.json` and `agents.json` stopped being group-readable along with the credentials.

## 2. Constraints, read from the code

Every value below is from `nix eval` of one attribute of `.#nixosConfigurations.example-google` (9 slots) or from the file named, taken at `a457d20`, the tree the design was written against.

| Constraint | Evidence | Value then |
|---|---|---|
| All slots boot one identical guest closure, so nothing per-slot can live in the guest configuration | `nix eval --raw …config.microvm.vms.slot-0.evaluatedConfig.config.system.build.toplevel.drvPath` and the same for `slot-8` | both `/nix/store/yb3c4yi…-nixos-system-loft-26.05pre-git.drv` |
| microvm.nix's host template runs one user for every instance | `microvm.nix` `nixos-modules/host/default.nix:12` `user = "microvm";` and `:323` `User = user;` | `nix eval --raw …config.systemd.services."microvm@".serviceConfig.User` → `"microvm"` |
| The per-VM options are guest-configuration selectors, not host-unit settings | `nix eval --json …config.microvm.vms.slot-0 --apply builtins.attrNames` | `["autostart","config","evaluatedConfig","extraModules","flake","nixpkgs","pkgs","restartIfChanged","specialArgs","updateFlake"]` |
| Each instance does get its own unit drop-in, which is where a per-slot `User=` can go | `microvm.nix` `nixos-modules/host/default.nix:160` `"microvm@${name}"` and `:169` `overrideStrategy = "asDropin";` | `nix eval --json …config.systemd.units."microvm@slot-0.service".overrideStrategy` → `"asDropin"`; its `.text` had no `User=` line |
| The config share is 9p, read-only, with the path in QEMU's argv | `internal/host/slotvm/slotvm.go:27` `-fsdev local,id=loftconfig,security_model=none,readonly=on,path=<slots>/<n>/config` | guest mount: `nix eval --json …slot-0.evaluatedConfig.config.fileSystems."/etc/loft".options` → `["trans=virtio","version=9p2000.L","ro","msize=262144"]` |
| 9p is served by QEMU itself, so the file must be readable by the uid QEMU runs as | same argv; there is no per-share daemon | no `virtiofsd` unit is configured: `microvm.vms.slot-0.evaluatedConfig.config.microvm.credentialFiles` is `{}` and `microvm.shares` is unused |
| The share directory and its files were group `loftbox-vm` | `nix eval --json …config.systemd.tmpfiles.rules` → `"d /var/lib/loftbox/tenants 2750 loftbox-portal loftbox-vm -"`; `writeConfig` (`slots.go:190`) writes through `writeAtomic(…, 0o640, …)` (`slots.go:224`) | `nix eval --json …config.systemd.services.loftbox-portal.serviceConfig` → `"Group":"loftbox-vm","UMask":"0027"` |
| Who is in that group | | `nix eval --json …config.users.users.microvm` → `"extraGroups":["loftbox-vm"]`; `…users.loftbox-egress` → `["loftbox-vm"]`; `…systemd.services.loftbox-egress.serviceConfig` → `"SupplementaryGroups":["loftbox-vm"],"ReadOnlyPaths":["/var/lib/loftbox/slots","/var/lib/loftbox/tenants"]` |
| QEMU's other per-slot handholds are declared per slot in Nix | `systemd.network.netdevs."40-loft-s<n>".tapConfig` | `{"Group":"kvm","User":"microvm","VNetHeader":true}` |
| `loftd` binds the SLiRP guest address, reached through hostfwd | `cmd/loftd/main.go:109` default `addr.Guest(addr.LoftdPort)`; `slotvm.go:29` `hostfwd=tcp:127.0.0.1:13080+n-10.0.2.15:3080` | `10.0.2.15:3080` |
| `loftd`'s credential is the key `setup` renders into `/run/loft` | `internal/guest/setup/setup.go:437` writes `/run/loft/loftd.key` 0400 `loftd:loftd` | read from the share at `setup.go:386` |
| The portal needs the same key after a restart, from disk | `internal/host/portal/lifecycle.go:181` `m.layout.loftdKey(id)` in `rebuild` | read `tenants/<T>/config/loftd.key` (`slots.go:277`) |
| The egress proxy reads the share on every request | `internal/host/egressproxy/proxy.go:420` `SlotBindings` read `identity.json` and `agents.json` (only `name`, `signIn`, `signInHosts`) | `slots/<n>/config/…`, re-read per request |
| A guest can reach only two host ports, and nothing reaches into the guest uninvited | `nix eval --raw …slot-0….networking.nftables.tables.loft.content` → `ip daddr 10.77.0.0/16 … tcp dport { 80, 3128 } accept`; host: `…config.networking.nftables.tables.loftbox.content` → `tcp dport { 3001, 3128 } accept`; SLiRP `restrict=on` | so any host→guest handoff is 9p, fw_cfg or a new port on both firewalls |
| A network handoff would also have to move `loft-setup`'s place in the boot | `nix eval --json …slot-0….systemd.services.loft-setup.before` | `["systemd-networkd.service", …]`: `setup` runs *before* the network because it writes `/run/systemd/network` (`setup.go:440`) |
| microvm.nix has a credential channel (fw_cfg), but its paths live in the shared guest config | `microvm.nix` `nixos-modules/microvm/options.nix:1145` `credentialFiles`; `lib/runners/qemu.nix:164` emits `-fw_cfg name=opt/io.systemd.credentials/<name>,file=<path>` | `nix eval --json …slot-0….microvm.credentialFiles` → `{}`; one value for all slots |
| Only the argv built by `qemu-args` varies per slot at runtime | `microvm.nix` `lib/runner.nix:180` `runtime_args=$(${extraArgsScript})`; `cmd/loftbox/main.go:246` derives the slot from the working directory | `microvm.extraArgsScript` = `…/loftbox qemu-args -slots /var/lib/loftbox/slots` |
| Capacity is eval-time | `nix/modules/slots.nix` `maxSlots = 254`; `services.loftbox.capacity` | 9 on the example profile, 254 at most |

The first four rows are the whole problem in one line: the thing that reads the share (QEMU) is instantiated one way for every slot, and the only per-slot knob it has is its own unit drop-in.

What those evals return after §4, on `example-google`:

- `config.systemd.units."microvm@slot-0.service".text` carries `User=loftbox-slot-0` and `Group=loftbox-slot-0`; the same for every instance, and `config.users.users.microvm.extraGroups` is `[]`.
- `config.users.groups` and `config.users.users` grew `loftbox-slot-0` … `loftbox-slot-8`; each user is a system user whose primary group is itself and whose `extraGroups` are `["kvm","loftbox-vm"]`.
- `config.systemd.tmpfiles.rules` grew, per slot, `d /var/lib/loftbox/slots/<n> 2750 loftbox-portal loftbox-vm -` and `d /var/lib/loftbox/slots/<n>/config 2770 loftbox-portal loftbox-slot-<n> -`. The parent rule is needed: `systemd-tmpfiles` creates a missing parent of a `d` line `0755 root:root` (measured with `systemd-tmpfiles --root`, §4).
- `config.systemd.network.netdevs."40-loft-s3".tapConfig` is `{"Group":"kvm","User":"loftbox-slot-3","VNetHeader":true}`.
- The guest closure still evaluates to `/nix/store/37ygb2fcpr28c5dvfxiayif407b0sdb6-nixos-system-loft-26.05pre-git.drv` for both `slot-0` and `slot-8`, the same path as before the change.

## 3. Candidates

**C1 — a per-slot user for each slot's QEMU, and a per-slot config directory.** Each slot gets `loftbox-slot-<n>` as user and as group, the `microvm@slot-<n>` drop-in sets `User=`/`Group=`, the TAP is owned by that user, and `slots/<n>/config` becomes a real directory pre-created by tmpfiles as `2770 loftbox-portal loftbox-slot-<n>` so the setgid bit gives every file the portal writes there the slot's group. The share stops being `tenants/<T>/config`; the portal writes each bind's five files into the slot directory and clears it on release, so a tenant's directory holds only `state.img`.
*Cost:* 2 × capacity system accounts (18 at the example's 9 slots, 508 at `maxSlots`), one rendered drop-in line per slot, one `tapConfig.User` per slot, one tmpfiles rule per slot, ~70 lines in `internal/host/portal/slots.go`, a changed path in `internal/host/egressproxy/proxy.go` and one dependency in `internal/host/portal/server.go` (§4). No guest change at all: the guest closure's drvPath is unchanged, so the guest needs no rebuild and no re-verification.
*Failure mode:* it isolates QEMU, not microvm.nix's own helper units (`microvm-set-booted@`, `virtiofsd`, `tap-up`), which keep running as `microvm` or root — fine while they read no share, and a trap if one ever does. QEMU as a new uid must still open `/dev/kvm`, the TAP, the image and the share, which is a booted-host question (§6).

**C2 — the same per-slot user, but keep the share where it is and chgrp the two secret files.** `writeConfig` chowns `gateway.env` and `loftd.key` to group `loftbox-slot-<n>` and leaves everything else in `tenants/<T>/config`.
*Cost:* smaller than C1 — ~20 lines in `slots.go`, no tmpfiles, no directory move, the egress proxy keeps working. It needs one extra grant: POSIX lets an owner change a file's group only to a group it belongs to (`man 2 chown`), so `loftbox-portal` would join every slot group, or the unit would take `CAP_CHOWN`.
*Failure mode:* the boundary is a chgrp the portal must remember on every write, checked by nothing at eval time; the two files stay inside the tenant's directory, one bad `os.Rename` or one new writer away from 0640 `loftbox-vm` again. It also leaves the tenant directory in the shape `PRODUCT.md` §9 documented at the time, which is why it was tempting.

**C3 — take the two secrets out of the share and hand them over as a guest credential.** `qemu-args` would emit `-fw_cfg name=opt/io.systemd.credentials/loftd-key,file=slots/<n>/secret/loftd.key` per slot (the mechanism microvm.nix uses for `credentialFiles`, but its paths cannot be per-slot), and `loft-setup` would take `LoadCredential=loftd-key loftd-key`, reading `$CREDENTIALS_DIRECTORY` instead of two files in `/etc/loft`.
*Cost:* `qemu-args` and `slotvm.Args` grow two `-fw_cfg` pairs, the portal writes and revokes two extra files per bind, `slotvm_test` and the guest's `setup` change, and the guest closure now differs — which means a guest rebuild and a boot to trust it.
*Failure mode:* **it does not close the finding on its own.** QEMU has to open the file to put it in fw_cfg, QEMU was `microvm` for every slot, so slot m's QEMU could open slot n's `secret/loftd.key` exactly as it opened slot n's share: the read moves from the 9p path to the fw_cfg source. It is only safe stacked on C1.

**C4 — the portal serves the two secrets to the guest over the slot's own TAP address.** A per-slot listener on `10.77.<n+1>.1:<port>`, authenticated by the interface the request arrived on (`http.LocalAddrContextKey`, the trick `egressproxy.slotBinding` already uses at `proxy.go:128`), so a guest can only ever receive the secret for the slot it is running in. The port cannot be 80: the prerouting rule `iifname "loft-s*" tcp dport 80 redirect to :3001` would rewrite the destination before the listener sees it and the address the check reads would be gone.
*Cost:* the highest of the four. The portal has to bind one listener per slot and keep each bound slot's gateway key in memory, which `bindLocked` deliberately does not do; both firewalls grow a port (the two evals in §2); `loft-setup` has to split in two, because it currently runs before `systemd-networkd` and a fetch needs the network up, which puts a new unit between networkd and `loftd` with a retry loop and a fail-closed path when the fetch fails.
*Failure mode:* the boot sequence. A missing share file fails one unit with one message; C4 fails at the join of networkd, nftables, the portal's binding and the fetch, and none of it can be checked without booting a guest. It does close the read, because the secret never exists as a file any `microvm` process may open.

A per-slot **Unix** socket instead of a TCP listener does not answer the same question: a Unix socket is reachable from the host only, so it can serve the portal's own prober or the egress proxy but not the guest, and the guest is the process that needs the credentials. Every host→guest path is 9p, fw_cfg or a port on the TAP (the firewalls in §2), which is why C3 and C4 are the only handoff shapes there are.

**C5 — write the secrets into the tenant's own image with `debugfs`** (`mkfs` is already how the portal creates it, and `debugfs -w` needs no mount and no `CAP_SYS_ADMIN`). Rejected on one line: a guest that was killed leaves an unclean ext4, and `debugfs` on an unclean image risks the tenant's whole volume to save a chgrp.

**Choice: C1.** It is the smallest diff that removes the read *and* leaves a static check behind: the uid that systemd will run is a Nix expression (assertable, §5), not a protocol or a chgrp. It is also the only candidate that closes the class — the identity and agent-policy files in the share stop being group-readable along with the credentials — and the only one that does not touch the guest, so the change needs no guest rebuild to argue about and no guest boot to verify the guest half.

## 4. The change, as implemented

`nix/modules/host/default.nix` (beside the existing `forSlots` helpers; `tapConfig.User` is an edit of the existing block, not a second definition of it):

```nix
let
  slotName = n: "loftbox-slot-${toString n}";
  slotConfig = n: "${stateDir}/slots/${toString n}/config";
in
{
  users.groups = { … } // forSlots (n: { name = slotName n; value = { }; });
  users.users = { … } // forSlots (n: {
    name = slotName n;
    value = { isSystemUser = true; group = slotName n; extraGroups = [ "kvm" "loftbox-vm" ]; };
  });
  systemd.services = { … } // forSlots (n: {
    name = "microvm@slot-${toString n}";
    value.serviceConfig = { User = slotName n; Group = slotName n; };
  });
  systemd.network.netdevs = forSlots (n: { … value.tapConfig.User = slotName n; });
  systemd.tmpfiles.rules = [ … ] ++ lib.concatMap (n: [
    "d ${stateDir}/slots/${toString n} 2750 loftbox-portal loftbox-vm -"
    "d ${slotConfig n} 2770 loftbox-portal ${slotName n} -"
  ]) slots;
}
```

`loftbox-vm` stays the group of `slots/` and `tenants/` so a slot user can search the parent directories, and it stays on `loftbox-portal` and `loftbox-egress`; `microvm.extraGroups = [ "loftbox-vm" ]` is deleted, which is what removes the shared uid's read. `slots/<n>/config` at 2770 means the portal writes as the directory's owner and the kernel gives every file the slot's group, so no `chown` and no membership in the slot groups is needed.

Two things the design did not spell out, both learned while implementing:

- **`slots/<n>` needs its own rule.** `systemd-tmpfiles` creates a missing parent of a `d` line `0755 root:root`: measured by running `systemd-tmpfiles --root=… --create --boot` over `d …/slots 2750 …` and `d …/slots/0/config 2770 …`, which left `slots/0` at `drwxr-xr-x`. A root-owned `slots/<n>` is one the portal cannot write `policy.json` or the `state.img` symlink into, so every bind would fail on a real host. The rule for the config directory alone would be enough for the demonstration and wrong for the deployment, hence two rules per slot.
- **The guard is a gid lookup, and a bind is refused outside the `2770` shape.** `Deps.SlotGIDs` (`portal.SlotGIDs`, implemented against `/etc/group` by `etcSlotGIDs`) gives the expected gid; `layout.checkSlotShare` refuses the bind unless `slots/<n>/config` is a directory, `0770` with the setgid bit, and that gid. It is what turns a host whose `capacity` grew since the last boot, or one still carrying the old symlink, into a refused bind instead of a credential written into a directory `loftbox-vm` can read. `layout.clearSlotShare` removes such a symlink instead of following it.

Go, in `internal/host/portal`:

| Call | Change |
|---|---|
| `layout.tenantConfig(id)` | becomes `layout.slotConfig(s)`; `ensureTenant` creates `tenants/<T>` and the image only |
| `layout.writeConfig` | writes the five guest files into `slotConfig(s)`, and one `policy.json` into `slots/<n>` for the egress proxy: `{tenant, defaultAgent, agents:[{name,signIn,signInHosts}]}`, no `egressToken`; it creates `slots/<n>` first |
| `layout.checkSlotShare(s, gid)` | new, called from `bindLocked` before the write; `Deps.SlotGIDs` (`portal.SlotGIDs`) supplies the gid, faked in tests |
| `layout.boundTenant` | reads `slots/<n>/policy.json` instead of `readlink`, and parses the tenant id out of it |
| `layout.loftdKey` | takes the slot, reads `slotConfig(s)/loftd.key`; `rebuild` passes it |
| `layout.unlink` | empties `slotConfig(s)` (`clearSlotShare`), removes `policy.json` and the `state.img` symlink; `stripTenantSecrets` and its call in `releaseLocked` are gone, because no credential is left in a tenant directory to strip |
| `layout.link` | keeps the `state.img` symlink only; `slots/<n>/config` is the real directory tmpfiles created, so the 9p path in `slotvm.Args` does not move and the guest keeps reading `/etc/loft` as before |
| `egressproxy.SlotBindings` | one read: `slots/<n>/policy.json` |

`PRODUCT.md` changes with the Go commit: §4.1 (the slot user, the share, bind's guard and release's clear) and §9 (`tenants/<T>/` holds `state.img`; `slots/<n>/` holds `config/`, `policy.json` and the `state.img` symlink). `host.md`'s slot section points here.

Tests, in `internal/host/portal`: `TestStoppedTenantKeepsNoCredentials` is replaced by `TestStoppedTenantClearsTheSlotShare` (the share holds no files and `policy.json` is gone after release, the key rotates on the next bind), `TestBindRefusesAShareDirectoryItDoesNotOwn`, and `TestTenantDirectoryHoldsNoCredential`, which is the demonstration below. `TestRebuildAfterRestart` now plants the old tree's symlink and checks that a restart removes it rather than following it, and `TestSlotBindingsReadsAgentsJSON` became `TestSlotBindingsReadsPolicyJSON`.

## 5. The demonstration

One assertion, in the `assertions` list of `nix/modules/host/default.nix`:

```nix
{
  assertion = lib.all (
    n: lib.hasInfix "User=loftbox-slot-${toString n}" config.systemd.units."microvm@slot-${toString n}.service".text
  ) slots;
  message = "Every slot's QEMU must run as that slot's own user: the rendered microvm@slot-<n> unit must set User=loftbox-slot-<n>.";
}
```

It reads the drop-in systemd will load rather than the option that produced it. Red, on the tree it was written against:

```
$ nix eval --json .#nixosConfigurations.example-google.config \
    --apply 'c: builtins.elem "User=loftbox-slot-0" (builtins.split "\n" c.systemd.units."microvm@slot-0.service".text)'
false
```

Green on this tree, after §4: the same expression prints `true`, and `config.systemd.units."microvm@slot-0.service".text` holds `User=loftbox-slot-0` and `Group=loftbox-slot-0`. Both the `example-google` and `dev` hosts still evaluate to a derivation (`config.system.build.toplevel.drvPath`), which is where the assertions run. That evaluation peaked at 1.9 GB of RSS, so treat it like `loftbox-vet` on a small host.

A second assertion pins the other half, the directory:

```nix
assertion = lib.all (
  n:
  lib.any (
    r: builtins.match "d ${stateDir}/slots/${toString n}/config 2770 loftbox-portal loftbox-slot-${toString n} -" r != null
  ) config.systemd.tmpfiles.rules
) slots;
```

`nix eval --json …config --apply 'c: builtins.filter (r: builtins.match "d /var/lib/loftbox/slots/[0-9]+/config 2770 loftbox-portal loftbox-slot-[0-9]+ -" r != null) c.systemd.tmpfiles.rules'` returned `[]` on the old tree and returns nine rules on this one.

`TestTenantDirectoryHoldsNoCredential` is the Go half; it binds a tenant through the existing test env, walks `tenants/<T>`, and fails if any file is named `gateway.env` or `loftd.key`, or contains `LOFT_GATEWAY_KEY=`. Red, before the Go half of §4:

```
--- FAIL: TestTenantDirectoryHoldsNoCredential (0.03s)
    portal_test.go:943: …/state/tenants/t_4fziczevtcdlmoh3/config/gateway.env holds gateway.env:
        a credential belongs to the slot, not to the tenant
```

Green after it. Together they are the boundary: a credential exists only in `slots/<n>/config`, and that directory belongs to one slot's uid and group.

## 6. Not verified here, and not changed

**Needs a booted host** (`loftdev up`, then the same checks from `loftdev check host`):

- QEMU as `loftbox-slot-<n>` opens `/dev/kvm` (group `kvm`), the TAP (`tapConfig.User`, udev), `slots/<n>/state.img` through the symlink (group `loftbox-vm`), the 9p share (group `loftbox-slot-<n>`), and its working directory `/var/lib/microvms/slot-<n>` (0775 `microvm:kvm`, `nix eval …config.systemd.tmpfiles.settings."10-microvm"`). As far as that directory goes the slot user is only in group `kvm`, so it can search it but not write it; that should be enough for the runner QEMU starts (no QMP socket is configured), but it is the first thing to check.
- `systemctl show -p User microvm@slot-<n>` reports the slot user, and with slot 0 bound `setpriv --reuid loftbox-slot-1 --regid loftbox-slot-1 --init-groups cat /var/lib/loftbox/slots/0/config/loftd.key` and the same as `microvm` must both fail with `EACCES`, while `loftbox-slot-0` reads it. Every probe uses `--init-groups`, never `--clear-groups`: `slots/<n>` is `2750 loftbox-portal:loftbox-vm`, so the slot user's `loftbox-vm` membership is what lets it search the parent, and a cleared-group identity is refused at `slots/<n>` and proves nothing about the key. On the old tree the `microvm` read succeeded: that is the finding, and these two reads are the check worth adding to `loftdev check host`.
- The loop that matters end to end: wake two tenants, stop one, wake it again on a different slot, and confirm the first slot's user can no longer read its credentials.

**Upgrading an existing host** needs one more tmpfiles run than the activation gives it. `systemd-tmpfiles` does not turn an existing symlink into the directory a `d` line asks for: measured with `--root` over the new rules and a planted `slots/0/config` symlink, it prints `is not a directory` and leaves the symlink alone. The portal's next start removes those symlinks (`clearSlotShare`), and from then on every bind on that slot is refused (no directory at all) until the rules run again: one reboot, or `systemd-tmpfiles --create` once.

**Not changed, and why:**

- The image in `tenants/<T>/state.img` stays 0660 `loftbox-portal:loftbox-vm`, so any slot user can still read and write any tenant's volume. That is a bigger leak than the key and a different finding: closing it needs the same per-slot ownership on the image plus a rule for what an unbound tenant's image is owned by, and the volume has to survive the slot it is on.
- `agents.json` inside the share keeps the per-agent egress tokens, which the guest needs; the proxy's `policy.json` has none. A leaked egress token is useless against another slot because the proxy recomputes `HMAC(tenant, identity)` for the tenant of the slot it was called on (`proxy.go:170`).
- The guest keeps its slot check and its own firewall, and `identity.json` moved with the rest into the slot directory, so the display email stops being cross-tenant readable too. C1 changed no guest byte: the closure evaluated to `/nix/store/37ygb2fcpr28c5dvfxiayif407b0sdb6-nixos-system-loft-26.05pre-git.drv` for both `slot-0` and `slot-8` before and after the Nix half.
- The release-time delete keeps its promise: `layout.unlink` clearing the slot directory is what deletes the two files at the end of a bind, the same promise `stripTenantSecrets` made (`PRODUCT.md` §4.1), with no window in which a stopped tenant's credential exists at all.
