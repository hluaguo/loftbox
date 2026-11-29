# Loftbox

Multi-tenant AI agent workspaces on one KVM host, built from one Nix flake.

Users sign in through an OIDC provider. Each gets their own QEMU MicroVM with an agent (`loft-agent`), a Chromium desktop the agent can drive, and a workspace that persists between sessions. Model traffic goes through one gateway that holds the provider keys and enforces per-user budgets; no provider credential ever enters a guest.

The full specification is [PRODUCT.md](PRODUCT.md), which opens with the current status: the host, guest, gateway, egress proxy and agent are built, the workspace UI is a prototype against in-repo stubs, and the portal, admin and desktop apps are still to come. Design rules, architecture and infrastructure notes live in [`docs/`](docs/). Contributor and agent notes are in [AGENTS.md](AGENTS.md).

Planned capabilities and their priorities are tracked in the [roadmap](docs/roadmap/README.md).

## Try it

Requires Nix with flakes on `x86_64-linux` or `aarch64-linux`; booting guests needs `/dev/kvm`.

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev check           # lint, tests, gateway end-to-end, Nix checks
.lab/bin/loftdev up              # dev host VM with Dex (admin, alice, bob @loftbox.test) and a stub provider
```

## Deploy

```bash
go build -o .lab/bin/loftbox ./cmd/loftbox
.lab/bin/loftbox init -ssh root@203.0.113.10 -domain loft.example.com \
  -email ops@example.com -google-client-id <id> -ssh-allow 198.51.100.0/24 -disk /dev/disk/by-id/<disk>
.lab/bin/loftbox secrets set oidc-google
.lab/bin/loftbox deploy
```

See [PRODUCT.md §10–11](PRODUCT.md) for host configuration (`services.loftbox`) and deployment targets. Loftbox deploys to one machine you reach over SSH. Ready-made host configs live in [examples/](examples).

## License

Apache License 2.0. See [LICENSE](LICENSE).
