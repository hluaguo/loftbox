# Loftbox

**The private AI workplace you run.** Give your team AI-powered computers on infrastructure your organization controls, with the agents and models you choose.

Employees sign in through the organization's OIDC provider and get their own persistent workspace, backed by a QEMU MicroVM with an agent and a Chromium desktop they can watch and take over. Administrators govern admission, agent and model access, per-user budgets and network policies. The gateway holds operator-provided model credentials outside the guests, and [ACP](https://agentclientprotocol.com) lets the organization choose which agents power the workspace. The entire appliance runs on one KVM host, built from one Nix flake.

Workspace execution and persistent state live on the organization's infrastructure. Configured external models and connected websites may receive task data; gateway budgets cover requests routed through the gateway.

Loftbox is under active development. [PRODUCT.md](PRODUCT.md) describes the software at this commit and opens with what is not built. The [product strategy](docs/product-rules/STRATEGY.md) describes the intended customer, commercial open-source model and development priorities. Design rules, architecture and infrastructure notes live in [`docs/`](docs/). Contributor and agent notes are in [AGENTS.md](AGENTS.md).

Planned capabilities and their priorities are tracked in the [roadmap](docs/roadmap/README.md).

## Develop and test locally

For the everyday development loop, use Linux with Go 1.27.3, Node 24, pnpm 12.9.0 and Chromium. `nix develop` is an optional way to obtain these tools, not a requirement for running the local tests.

```bash
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev check --local        # lint, tests, Playwright, gateway end-to-end, fixture smoke; no Nix or VM
.lab/bin/loftdev check --local --fast # quick lint and unit/component tests; no browser or Nix
```

Run the browser regression suite independently or focus it on an app or a scenario:

```bash
.lab/bin/loftdev e2e
.lab/bin/loftdev e2e --project=workspace --grep "approval"
```

The headless tests build all four web apps and run them against fresh, local portal and guest service fixtures. No Nix invocation, VM, account login or paid model request is needed. If Chromium is not installed, follow the Playwright browser installation instructions in [browser verification](docs/infra/verification.md#loftdev-e2e). On a failure, open the HTML report in `.lab/e2e/report/index.html` for the browser traces and screenshots.

## Validate the appliance

Nix builds and the live host checks validate the packaging, networking and tenant isolation that local fixtures cannot prove. They require Nix with flakes on `x86_64-linux` or `aarch64-linux`; booting guests also needs `/dev/kvm`.

```bash
nix develop
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev check           # complete local suite plus Nix checks
.lab/bin/loftdev up              # dev host VM with Dex (admin, alice, bob, carol @loftbox.test) and a stub provider
.lab/bin/loftdev check host       # live host assertions
```

All offline smoke suites run without a VM or provider credentials:

```bash
.lab/bin/loftdev smoke all
.lab/bin/loftdev smoke agents --list-models
```

Run individual suites with `smoke gateway`, `smoke deepseek --stub`, `smoke oidc` or `smoke agents`. The last builds the packaged Claude Code and Codex adapters. The ordinary `loftdev check` includes the gateway and DeepSeek fixture checks and OIDC tests; the optional packaged-agent check is explicit.

To test a real model without booting a VM, put your key in the ignored `.dev.env` file at the repository root:

```dotenv
DEEPSEEK_API_KEY=<your key>
```

```bash
chmod 600 .dev.env
.lab/bin/loftdev smoke deepseek
```

The live test runs five bounded `deepseek-flash` requests through the gateway, verifies tool approval, session replay and usage reconciliation, and incurs real API charges. The model smoke checks share the same isolated in-process gateway and private temporary state; offline runs use the shared Go stub instead of a real model. See [verification](docs/infra/verification.md) for details.

## Deploy

```bash
go build -o .lab/bin/loftbox ./cmd/loftbox
.lab/bin/loftbox init -ssh root@203.0.113.10 -domain loft.example.com \
  -email ops@example.com -google-client-id <id> -ssh-allow 198.51.100.0/24 -disk /dev/disk/by-id/<disk>
.lab/bin/loftbox secrets set oidc-google
.lab/bin/loftbox deploy
```

Loftbox deploys to one machine you reach over SSH as root. See [Deploy](docs/infra/deploy.md) for the operator's view, [PRODUCT.md §10–11](PRODUCT.md#10-configuration) for `services.loftbox` and deployment, and [examples/](examples) for ready-made host configurations.

## License

Apache License 2.0. See [LICENSE](LICENSE).
