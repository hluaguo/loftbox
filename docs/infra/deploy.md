# Deploy

Loftbox deploys to one x86_64 Linux machine with KVM that you reach as root over SSH. `PRODUCT.md` §9–§11 records the behaviour; this page is the operator's view.

## 1. Write `loftbox.yaml`

```bash
loftbox init          # writes a commented loftbox.yaml in the current directory
```

Fill in `host`, `domain`, `email`, `disk` (`ssh root@host ls /dev/disk/by-id` lists them), `ssh.allow`, one `sign_in` provider and at least one `models.providers` entry. Secrets are `${VAR}` references, read from the environment or from `.env` next to the file:

```dotenv
GOOGLE_CLIENT_SECRET=...
ANTHROPIC_API_KEY=...
```

Agents: `loft` is always there. Add `claude` and/or `codex` under `agents`, each with `sign_in: gateway` (your provider keys, metered by the gateway) or `sign_in: user` (each person signs in with their own Claude or ChatGPT subscription). Anything the file does not cover goes in a NixOS module listed under `nix_modules`.

Before the first deploy, point DNS for `<domain>` and `ws.<domain>` at the host, and register `https://<domain>/callback` as the redirect URI at your identity provider.

## 2. `loftbox deploy`

`deploy` validates the file and renders `.loftbox/<name>/` next to it: `flake.nix` (host module, SSH target, agent modules, your `nix_modules`) and `loftbox.json` (the options). Neither holds a secret.

- **First run:** the target has no `/etc/loftbox`, so `deploy` kexecs it into a pinned NixOS installer with nixos-anywhere, partitions `disk` with disko, copies the secrets into `/etc/loftbox/secrets/`, installs and reboots. It refuses to reformat a disk already labelled `loftbox-data` unless you pass `-force -reason "<why>"`.
- **Later runs:** it uploads the secrets over SSH and runs `nixos-rebuild switch` on the target.

It finishes when `https://<domain>/healthz` and `https://ws.<domain>/_loftbox/enter` answer over TLS.

From a loftbox checkout, `deploy` builds that checkout (`git+file://`). Elsewhere it uses `source:` from the file, default `github:hluaguo/loftbox`.

What `deploy` assumes and does not check: root SSH login, UEFI boot, a disk large enough for a 1 GiB ESP, 64 GiB root and the data partition, DNS for both origins, and ports 80 and 443 reachable for ACME.

## 3. `loftbox rollback`

Switches the host to its previous NixOS generation.

## Sizing

Each running workspace takes `workspaces.memory_mib` of host RAM (default 6144). `workspaces.max_running` (default 4) caps how many run at once; more sign-ins wait in a queue, and the portal also queues a wake while the host is short of free memory.
