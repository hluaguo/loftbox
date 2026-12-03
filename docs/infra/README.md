# Infrastructure

How Loftbox is built, checked and shipped. Configuration and deployment are recorded in `PRODUCT.md` §9–§14.

| Page | Covers |
|---|---|
| [nix.md](nix.md) | The flake: outputs, package derivations, source filters, assertions, iteration |
| [tooling.md](tooling.md) | `loftdev`: every command and what it needs |
| [smoke.md](smoke.md) | Live one-slot deployment, functional checks and recorded motion review |
| [deploy.md](deploy.md) | `loftbox.yaml`, `init`, `deploy`, `rollback`, and the secret rules |

**Never commit `.lab/`, `.env`, `.loftbox/` or any secret.** Secrets come from `${VAR}` in `loftbox.yaml` and are uploaded over SSH, never into the Nix store (P7).
