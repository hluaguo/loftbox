# Loftbox

**Self-hosted AI agent workspaces, one VM per person.**

People sign in with your identity provider (Google, Microsoft Entra, or any OIDC). Each one gets a private, persistent workspace in its own QEMU MicroVM: an AI agent, a Chromium desktop the agent can drive (and you can take over), a terminal and a file browser. Your model API keys stay on the host behind a metering gateway, so no workspace ever sees them.

The whole thing runs on one KVM machine and is built from one Nix flake.

- **Agents:** `loft` (built on [Pi](https://www.npmjs.com/package/@earendil-works/pi-agent-core)) out of the box, plus optional **Claude Code** and **Codex**. Any [ACP](https://agentclientprotocol.com) agent works.
- **Bring your own subscription:** Claude Code and Codex can run on each person's own Claude or ChatGPT plan instead of your API keys.
- **Model gateway:** OpenAI, Anthropic and any OpenAI-compatible endpoint, with per-person budgets and rate limits.
- **Isolation:** one VM per active user, no guest-to-guest networking, and egress through a proxy with allow or deny rules.
- **Configured, not administered:** there is no admin console. Who can sign in, which agents and models exist, budgets and egress all live in one `loftbox.yaml`.

> Loftbox is early software. Expect rough edges, and pin a commit if you deploy it.

## Try it locally

You need an **x86_64 Linux** machine with **KVM** (`/dev/kvm`) and **[Nix](https://nixos.org/download) with flakes**. The dev VM takes 8 GiB of RAM; adjust it in `nix/modules/targets/dev-vm.nix`.

```bash
git clone https://github.com/hluaguo/loftbox && cd loftbox
nix develop                                   # Go, Node 24, pnpm 12
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev up                           # builds and boots a dev host VM
```

Open **http://portal.loftbox.localhost:8080** and sign in as `alice@loftbox.test` with password `loftbox`. The dev host uses a built-in stub model, so nothing is billed. `loftdev status` shows what's running, `loftdev ssh` opens a shell on the host, and `loftdev down` stops it.

## Deploy to your own server

You need a fresh x86_64 machine with KVM that you can reach as root over SSH (a dedicated server, a homelab box, or a cloud VM with nested virtualization), a domain, and an OIDC client.

```bash
go build -o loftbox ./cmd/loftbox
./loftbox init        # writes loftbox.yaml
```

```yaml
host: root@203.0.113.10
domain: loft.example.com          # workspaces are served at ws.loft.example.com
email: ops@example.com            # Let's Encrypt
disk: /dev/disk/by-id/nvme-...    # wiped on the first deploy

ssh:
  keys: [~/.ssh/id_ed25519.pub]
  allow: [198.51.100.0/24]

sign_in:
  google:
    client_id: 1234.apps.googleusercontent.com
    client_secret: ${GOOGLE_CLIENT_SECRET}
    allow_domains: [example.com]

models:
  providers:
    anthropic: ${ANTHROPIC_API_KEY}
  default: [claude-sonnet-4-5]
  budget_usd: 10

agents:
  claude: { sign_in: user }       # each person uses their own Claude plan
  codex: { sign_in: gateway }     # uses your keys through the gateway

workspaces:
  max_running: 4
  memory_mib: 6144
```

Put the secrets in a `.env` file next to it (keep it out of git), point DNS for `loft.example.com` and `ws.loft.example.com` at the host, register `https://loft.example.com/callback` with your identity provider, then:

```bash
./loftbox deploy
```

The first run installs NixOS on the machine with [nixos-anywhere](https://github.com/nix-community/nixos-anywhere). Later runs update it in place, and `loftbox rollback` goes back one generation. Settings the YAML doesn't cover can go in your own NixOS modules (`nix_modules: [./extra.nix]`), or you can use the `services.loftbox` NixOS module directly. See [docs/infra/deploy.md](docs/infra/deploy.md) and [PRODUCT.md §10–11](PRODUCT.md#10-configuration).

## Develop

```bash
.lab/bin/loftdev check            # gofmt, go vet, tsc, then all Go and JS tests
.lab/bin/loftdev test gateway     # one Go package, or an app: agent, claude, codex, portal, workspace, desktop
.lab/bin/loftdev web workspace    # Vite dev server against the running dev VM
```

| Path | What |
|---|---|
| `cmd/loftbox`, `internal/host` | host binary: portal (sign-in, VM lifecycle), egress proxy, `init`/`deploy` |
| `gateway/` | the model gateway (pass-through, metering, budgets) |
| `cmd/loftd`, `internal/guest` | the in-VM service: workspace UI, ACP client, files, desktop, terminal |
| `agent/`, `claude/`, `codex/` | the `loft`, Claude Code and Codex ACP agents (TypeScript) |
| `web/` | the workspace, portal and desktop web apps (SolidJS) |
| `nix/` | NixOS modules for host and guest, and package builds |

[PRODUCT.md](PRODUCT.md) describes how everything behaves; [docs/architecture](docs/architecture/README.md) explains how it's built. Contributor notes, for people and coding agents alike, are in [AGENTS.md](AGENTS.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).
