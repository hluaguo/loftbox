# Loftbox

**The private AI workplace you run.** Give your team AI-powered computers on infrastructure your organization controls, with the agents and models you choose.

Employees sign in through the organization's OIDC provider and get their own persistent workspace, backed by a QEMU MicroVM with an agent and a Chromium desktop they can watch and take over. Administrators govern admission, agent and model access, per-user budgets and network policies. The gateway holds operator-provided model credentials outside the guests, and [ACP](https://agentclientprotocol.com) lets the organization choose which agents power the workspace. The entire appliance runs on one KVM host, built from one Nix flake.

Workspace execution and persistent state live on the organization's infrastructure. Configured external models and connected websites may receive task data; gateway budgets cover requests routed through the gateway.

Loftbox is under active development. [PRODUCT.md](PRODUCT.md) specifies the running software and opens with its current status. The [product strategy](docs/product-rules/STRATEGY.md) describes the intended customer, commercial open-source model and development priorities. Design rules, architecture and infrastructure notes live in [`docs/`](docs/). Contributor and agent notes are in [AGENTS.md](AGENTS.md).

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
