# Infrastructure

How Loftbox is built, checked and shipped. Deployment and lint are recorded in `PRODUCT.md` §9–§14.

| Page | Covers |
|---|---|
| [nix.md](nix.md) | The flake: outputs, package derivations, source filters, assertions, iteration |
| [tooling.md](tooling.md) | `loftdev`: every command, environment variables, pnpm behaviour |
| [lint.md](lint.md) | `loftbox-vet`, `loft-oxlint`, exemptions, and how to turn a mistake into a rule |
| [devex.md](devex.md) | What each check costs, memory limits, targeted modes, and what one worker may run at once |
| [deploy.md](deploy.md) | `init`, `deploy`, `rollback`, `secrets`, the dev VM, and the secret rules |
| [verification.md](verification.md) | `loftdev check` and `loftdev check host`: what they prove and what they miss |

Two rules hold everywhere:

- **Never commit `.lab/`, `.lab-ssh/` or any secret.** Secrets go through `loftdev secrets set`, never into `deploy/` and never into the Nix store (P7).
- **A recurring mistake becomes a check, not a paragraph.** A `loftbox-vet` analyzer, a `loft-oxlint` rule with a fixture, a Go test, or a Nix assertion. Never a new bullet in this directory.
