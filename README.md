# Loftbox

Loftbox gives everyone on your team a Linux workspace with an AI agent, hosted on a server you control. Sign in from a browser, ask the agent to work on a file, and open the result in the same workspace. You can use the terminal yourself or take over the Chromium desktop while the agent is working.

Each active user gets their own QEMU MicroVM on one KVM host. Files and conversations persist when the VM stops. Your team's model API keys stay on the host, where a gateway meters usage and enforces per-person budgets.

## Try it locally

The demo runs the portal, a workspace, and a stub model on your machine. It uses demo accounts and makes no billable model calls. You'll need x86_64 Linux with KVM and nested virtualization, Nix with flakes enabled, and 8 GiB of RAM available for the dev host VM.

```bash
git clone https://github.com/hluaguo/loftbox.git
cd loftbox
nix develop
go build -o .lab/bin/loftdev ./cmd/loftdev
.lab/bin/loftdev up
```

1. Open the [local portal](http://portal.loftbox.localhost:8080) and sign in as `alice@loftbox.test` with password `loftbox`.
2. Open the workspace terminal and run `echo 'Hello from Loftbox' > hello.txt`. Open `hello.txt` in the file browser to see the same file.
3. Start a conversation and send a message to see the stub respond. When you're finished, run `.lab/bin/loftdev down` on the host.

## Run it for your team

- **Choose an agent.** The default agent, `loft`, can run shell commands, edit files, and build Word documents, spreadsheets, and slide decks. You can offer Claude Code, Codex, or another agent that speaks the Agent Client Protocol in the same workspace UI. Optional agents have their own provider terms. [Agent guide](docs/architecture/agents.md)
- **Choose who gets access.** Connect Google, Microsoft Entra, or another OpenID Connect provider. Set admission rules, workspace capacity, and outbound network policy in `loftbox.yaml`. [Configuration reference](PRODUCT.md#10-configuration)
- **Control model spending.** Route model calls to OpenAI, Anthropic, or an OpenAI-compatible endpoint through the host gateway. Set per-person budgets and rate limits for that traffic. An agent using a person's own provider account is billed separately by that provider. [Gateway design](docs/architecture/gateway.md)

Loftbox is early software intended for evaluation. Before putting sensitive data in a workspace, review the isolation guarantees and plan how you'll back up user volumes. [Security model](PRODUCT.md#1-properties)

### Deploy a host

Start with a dedicated x86_64 KVM machine reachable as root over SSH, a domain, and an OIDC client. From the checkout, generate the configuration for your server.

```bash
go build -o .lab/bin/loftbox ./cmd/loftbox
.lab/bin/loftbox init
```

Edit the generated `loftbox.yaml` and supply provider secrets through environment variables or a local `.env` file. **The first deployment erases the selected disk and installs NixOS.** Follow the deployment guide to configure DNS, register the sign-in callback, and check the disk before running `.lab/bin/loftbox deploy`. [Deployment guide](docs/infra/deploy.md)

## Develop

Inside `nix develop`, use the `loftdev` binary built in the quickstart.

```bash
.lab/bin/loftdev check          # Lint and run the Go and JavaScript test suites
.lab/bin/loftdev test gateway   # Run the gateway tests
.lab/bin/loftdev web workspace  # Run the workspace UI against the dev VM
```

[Architecture](docs/architecture/README.md) · [Contributor guide](AGENTS.md) · [Product specification](PRODUCT.md) · [Roadmap](docs/roadmap/README.md)

## License

Loftbox is licensed under the [Apache License 2.0](LICENSE). Bundled third-party components and optional agents retain their upstream licenses.
