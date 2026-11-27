# Handoff

State of `main` at the move from the macOS laptop (8 GB RAM, short on disk) to a Fedora 44 development machine with KVM. Work happens on `main`. Delete this file once the open items below are done or moved into issues.

## Where things stand

`PRODUCT.md` is the spec and `AGENTS.md` holds the working rules; read both first. Built and committed:

- **Host:** `loftbox` (portal, gateway, egress proxy, secrets, `qemu-args`), the NixOS host module, slot networking, Caddy and Dex for dev.
- **Guest:** `loftd` and `setup`, plus the guest module. One guest evaluation serves every slot, and per-slot QEMU args come at runtime from `loftbox qemu-args`.
- **Agent:** `loft-agent` (TypeScript on pi-ai 1.6.1) with tests and a gateway end-to-end test covering all three wire formats. It still serves its own HTTP UI; PRODUCT.md §7.4–7.5 now specify ACP instead (open item 5).
- **Lint:** `loftbox-vet` (Go analyzers) and `loft-oxlint` (oxlint 1.95 with landmines, eslint-plugin-solid and `loftbox-guard`), with one exemptions file.
- **Tooling:** `loftdev` (lint, check, gen prices, slots, dev VM, SSH init/deploy/rollback/secrets).

Last verified on the old machine:

| Check | Result |
| --- | --- |
| `go vet ./...`, `go test ./...`, `go -C lint test ./...` | pass |
| `lint/oxlint` rule fixtures (`node --test test-rules.mjs`) | 31/31 pass |
| `loftdev lint` (vet, oxlint, agent typecheck) | pass |
| agent tests and typecheck, `loft-oxlint` under pnpm 12.9.0 | pass |
| `loftdev check` | last full pass was before the oxlint work |
| Guest TCG boot | multi-user, tenant bound, loftd auth, agent ok, desktop running, `/files/` lists |
| Cua in the guest | was `ok:false`; the root cause is fixed but **not yet re-verified** |

## Resume on Fedora

1. Install Nix with flakes. The Determinate Systems installer handles SELinux.
2. Make sure your user can open `/dev/kvm` (usually via the `kvm` group).
3. Put Go, Node 24 and pnpm 12 on PATH. There is no `devShells.default` yet:
   ```bash
   nix shell nixpkgs#go nixpkgs#nodejs_24 nixpkgs#pnpm_12
   ```
   Each `package.json` pins `pnpm@12.9.0` (the nixpkgs `pnpm_12`), and a newer pnpm switches to it on its own.
4. Build and check:
   ```bash
   go build -o .lab/bin/loftdev ./cmd/loftdev
   .lab/bin/loftdev check
   ```

`LOFTDEV_NIX` is not needed on Fedora; it only existed to route `nix` into a container on the Mac.

## Open items, in order

1. **Refresh the two pnpm dependency hashes.** The move to pnpm 12 left `hash = lib.fakeHash` in `nix/packages/loft-agent.nix` and `nix/packages/loft-oxlint.nix`. Build `.#loft-agent.pnpmDeps` and `.#loft-oxlint.pnpmDeps`, and paste the `got:` hash from each failure. Also confirm `fetchPnpmDeps` accepts the lockfiles' new `packageManagerDependencies` block.
2. **Add `devShells.default`** (Go, nodejs_24, pnpm_12) so setup is just `nix develop`.
3. **Run `loftdev check` end to end.** It now includes oxlint and the `checks.<system>.oxlint` Nix check, and the `loft-oxlint` Nix package (`nix/packages/loft-oxlint.nix`) has never been built.
4. **Boot the guest and confirm `/status` shows `"cua":{"ok":true}`.**
   - The cause was that python-xlib ignores `FamilyWild` Xauthority entries; setup now also writes a `FamilyLocal` entry for the hostname.
   - `/status` now carries each failed probe's `error`, so a failure explains itself.
   - Then check `/files/`, and that a stock Cua client can take a screenshot through the gate on `:8001`.
5. **Move agents to ACP** (PRODUCT.md §7.3–7.5). The protocol is ACP v1 (JSON-RPC over stdio). There is no official Go SDK, so `loftd`'s client is first-party; `loft-agent` and `web/workspace` use `@agentclientprotocol/sdk`.
   - Guest module: `guest.agents.<name>` and `defaultAgent` with assertions, the per-agent socket and templated service units, `/run/loft/agents/<name>.env` rendered by setup, `loft-terminal.socket`, and the firewall without `3081`.
   - `loftd`: the ACP client over the agent sockets, `/acp/ws`, session logs in `/var/lib/loft/sessions/`, `busy` from in-flight turns, `loftd computer-mcp`, `loftd pty` and `/terminal/ws`, and drop the `3081` reverse proxy.
   - `loft-agent`: `acp` subcommand on stdio, computer tools from MCP instead of `LOFT_COMPUTER_CUA_URL`, `mode` and `model` config options, `loadSession`, `usage_update`; remove the HTTP server, REST and SSE.
   - `examples/agents/`: Claude Code (`@agentclientprotocol/claude-agent-acp`) and Codex (`@agentclientprotocol/codex-acp`) profiles, each with `signInHosts` and provider-hosted tools off by default, checked against the gateway with the stub provider.
   - Per-agent users `agent-<name>` sharing the workspace through `loftws`; per-identity egress tokens (`egress-identity.key`, HMAC over tenant and identity) in each agent's `HTTP_PROXY`; the egress proxy checking `Proxy-Authorization`, logging `identity`, and scoping rules and `signInHosts` per agent.
   - No length caps by default: drop `loft-agent`'s step limit (optional `LOFT_MAX_STEPS`) and add the gateway's optional USD-per-hour limit, off by default.
   - Admin policy: the Agents page and `portal.db` agent policy written into the config share at bind; hosted-tool types and prices per key in the gateway, metered from provider usage; egress allowing `signInHosts` for tenants with a `user` sign-in agent.
6. **Build the `web/` apps** (PRODUCT.md §2.1, §12): portal, admin, desktop (noVNC), workspace and shared.
   - **Already there:** `web/` is a pnpm workspace, and `web/shared` (`@loftbox/shared`) depends on `solid-js` and `@solidjs/web` ^2.0.4 plus [UI SDK](https://ui-sdk.dev/docs) (`@ui-sdk/solid`, `@ui-sdk/core` 0.1.0-beta.17). It has only a `package.json` so far.
   - **Design system first:** Tailwind CSS, but apps use only the Loftbox design system in `web/shared` (theme tokens plus components built on UI SDK). Extend `no-raw-colors` to ban Tailwind palette classes and arbitrary values outside `web/shared`, and lint CSS files too, not just strings in JS/TS.
   - **Tests:** Vitest with happy-dom for component tests and browser mode (headless Chromium) for popups, focus and layout. UI SDK documents jsdom; if happy-dom breaks its behaviours, switch the whole suite to jsdom rather than mixing per file.
   - **Each app:** a Vite single-page app (no SolidStart or server rendering), built in its own Nix derivation and embedded with `go:embed` (`go.nix` already takes a `webDist` param); `web/workspace` goes into `loftd` and speaks the `/acp/ws` protocol (PRODUCT.md §7.5). `loft-oxlint` already scopes its rules to `web/<app>/{src,test}`.
   - **Vite:** every app config needs `optimizeDeps: { exclude: ["@ui-sdk/core"] }`, or ui-sdk components throw in development. Enforce it with a check rather than prose.
   - **Agent skill:** the `ui-sdk` skill is in `.agents/skills/ui-sdk`, pinned in `skills-lock.json`. Where it conflicts with this repo (it allows occasional comments and `test.fails`), the repo's rules and lint win.
7. **Add `loftdev web <app>`:** a Vite dev server against a local backend and the stub provider.
8. **Implement `loftdev check host`** (PRODUCT.md §14), which `loftdev up` can now run against. `check host --real` repeats the gateway check against a real LLM provider (an OpenAI or Anthropic API key, not the stub) to prove prompt caching end to end; it's optional and needs whatever key the operator has.
9. **Deploy guard:** implement "never reformat a disk labelled `loftbox-data`" (PRODUCT.md §11).

## Settled since the move

- **"uisdk"** in PRODUCT.md §2.1 is [UI SDK](https://ui-sdk.dev/docs).
- **Solid 2 is stable** (`solid-js` and `@solidjs/web` 2.0.4), so the apps build on it directly.
- **UI SDK being beta is fine.** It's there to give agents a better way to design UI interactions; upgrade it deliberately.
- **Cloud deploy is out of scope** for this bootstrap: the GCE and EC2 profiles are gone, and `loftdev` deploys only to an SSH host.
- **Styling** is Tailwind through our own design system; **web tests** are Vitest (see item 5).
- **pnpm 12.9.0** everywhere, matching nixpkgs `pnpm_12`.

## Working preferences

- Follow poteto's "All Code Is Slop (Except Mine)":
  - ban whole categories instead of explaining their nuances;
  - no comments, directives included;
  - folder layout decides what may import what;
  - every recurring fix becomes a lint rule, test or Nix assertion, never prose.
- A check with a bypass, a stale exemption or a silent skip is worse than no check.
- Treat `lint/exemptions.json` entries as debt; its budget only goes down.
- Users come only from OIDC; tenants are provisioned on first login.
- No vertical or industry content in core. Don't reintroduce dsh, Bifrost, `users.json` or shell scripts.
- `PRODUCT.md` stays present tense, with no phases or plans in it.
- Keep commits focused (Nix, Go, agent, lint and tooling apart), and verify before finishing.

## Booting one guest by hand

`loftdev up` boots the full dev host. To check guest behaviour alone, build the runner and start QEMU yourself with one slot's resources:

```bash
nix build .#nixosConfigurations.dev.config.microvm.vms.slot-0.evaluatedConfig.config.microvm.declaredRunner
```

The slot directory needs:

- `state.img`: ext4 labelled `loft-state`, made with `mkfs.ext4 -L loft-state -E root_owner=0:0`.
- `config/identity.json`: `{"tenant":"t_phe7zarl2uxaqmot","email":"a@b.test","name":"A","slot":0}`
- `config/gateway.env`: `LOFT_GATEWAY_KEY=…`
- `config/loftd.key`
- `config/models.json`

Take `-kernel`, `-initrd`, `init=` and the store disk from `bin/microvm-run`, then add the slot devices that `loftbox qemu-args` would add:

```
-drive id=loftstate,format=raw,if=none,file=<dir>/state.img -device virtio-blk-pci,drive=loftstate,serial=loft-state
-fsdev local,id=loftconfig,security_model=none,readonly=on,path=<dir>/config -device virtio-9p-pci,fsdev=loftconfig,mount_tag=loft-config
-netdev user,id=slirp,restrict=on,hostfwd=tcp:127.0.0.1:13080-10.0.2.15:3080 -device virtio-net-pci,netdev=slirp,mac=02:00:00:00:00:01
-netdev user,id=loft,restrict=on,net=10.77.1.0/24,host=10.77.1.1 -device virtio-net-pci,netdev=loft,mac=02:4c:46:00:00:00
```

Then query loftd:

```bash
curl -H 'X-Loftbox-Tenant: t_phe7zarl2uxaqmot' -H "X-Loftbox-Key: $(cat <dir>/config/loftd.key)" http://127.0.0.1:13080/status
```

To see the guest journal on the serial console, add `systemd.journald.forward_to_console=1` to `-append`.
