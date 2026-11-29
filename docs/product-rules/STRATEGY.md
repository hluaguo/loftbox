# Product Strategy

**Loftbox is the private AI workplace you run.** Give each employee a computer for AI-assisted work, on infrastructure the organization controls, with the agents, models and access policies the organization chooses.

This document describes the intended product direction and commercial model, not features or editions already available. [PRODUCT.md](../../PRODUCT.md) remains the specification of the running software; its properties apply to every edition. The [principles](PRINCIPLES.md) and [userflows](userflows.md) define the experience.

## 1. Start With One Workplace, Not an Agent Platform

Loftbox has two audiences within an organization:

| Person | What they are buying or using |
| --- | --- |
| Employee | A ready-to-use AI workplace that completes tasks, operates a separate browser with visible human control, produces files and other deliverables, and keeps their work between visits. |
| IT lead or operator | One deployable system for providing those workplaces, managing identity, choosing agents and models, controlling spend and access, and maintaining the service. |

The first commercial audience is a technology-capable organization of roughly 20–200 employees that already operates servers or cloud infrastructure, wants employees to use AI for ordinary work, and has a concrete reason not to rely solely on a model vendor's hosted workspace. Sell to the person accountable for the deployment, not to each employee. A single host serves a bounded number of concurrent workspaces, not an unlimited number of simultaneous users; size it for the organization's actual usage.

The first workflows are document and data analysis, research and report production, and work in approved web applications. An employee should be able to complete any of these without installing an agent, obtaining an API key or understanding Nix, ACP or virtual machines.

The defining demonstration is an IT lead deploying the workplace, an employee signing in and turning a document or web task into a usable file, and the IT lead seeing the resulting model usage and retaining control of the account. The employee can return later to the same workspace and revise the work, and the operator can recover it if the host fails. This is the experience the product must make repeatable; independent proof of a model call, desktop screenshot or VM boot is not enough.

Homelab users, independent developers and small teams can adopt the community edition. They are valuable users and contributors, but Loftbox is not primarily a consumer chatbot, a coding IDE, a workflow builder, or a sandbox API for other developers. Large regulated enterprises are not the first sales target: the product must earn its security and operational reputation before promising enterprise assurances.

The alternative is not simply a better AI chat interface. The differentiation is the combination of a complete employee-facing workplace, independently chosen agents and models, infrastructure-level isolation and centralized administration. Private execution does not mean information never leaves the organization: external model calls and third-party websites still receive the data required for the task. The gateway's spending and hosted-tool policies apply to traffic routed through it, not to agents deliberately configured for their own subscription sign-in.

## 2. The Product Experience

The product is a single appliance with three responsibilities, not three separate things to configure or buy.

| Surface | Product responsibility |
| --- | --- |
| Workspace | Sign in, start a task, bring files, work with the chosen agent, inspect progress and approvals, watch or take over the browser, and use the resulting deliverables. Hide infrastructure details unless something needs attention. |
| Admin | Admit or suspend employees, assign approved agents and models, set budgets and egress rules, understand actual usage and workspace availability, and diagnose policy denials. Make the impact of a change clear. |
| Operator | Install the appliance on a dedicated supported host, configure identity and provider credentials, size capacity, update, back up, restore and maintain the service with a documented recovery path. |

The employee experience should begin with useful work, not infrastructure setup. The operator chooses a working default agent and models; other options appear only when needed. Changing agents should not require changing the workplace.

The first deployment should have one documented path using a supported dedicated x86-64 Linux/KVM host, company OIDC and organization-owned model access. Make preflight requirements, disk preparation, deployment failures, and recovery understandable, including that the initial installation replaces the host operating system. The audience operates its own infrastructure, but should not need to become a Loftbox developer.

Skills, apps and connectors extend the workplace rather than becoming a competing product. The catalog is an entry point to approved work capabilities, not a commercial marketplace or a collection of integrations with uncertain access. Browser-based apps and API connectors must be distinguished honestly. Internal network access is not implied by self-hosting; the current network isolation properties still apply. Vertical workflows belong in skills and plugins, as in [Principles §4](PRINCIPLES.md#4-clear-division-of-labor).

## 3. One Open Product, Paid Operation

The intended model is commercial open source: adoption through a complete community product, revenue from supported private deployments and additional organizational operating capabilities. An organization can inspect and trial the execution boundary on its own infrastructure without committing to a vendor. A community can also expand agent interoperability and deployment experience. The durable commercial advantage must be trustworthy releases, operational reliability, integration quality and customer relationships, not exclusive possession of code. Open source is not a substitute for a commercial offer, and a commercial offer must not make the community product a demonstration.

| Offering | Intended scope | Who operates it |
| --- | --- | --- |
| **Loftbox Community** | The complete single-host workplace: user and admin experiences, ACP agents, isolation, identity, model access and budgets, egress, activity, installation, updates, and a documented way to export, back up and recover the organization's data. No artificial seat limit and no mandatory Loftbox cloud service. | The customer |
| **Loftbox Business** | A supported deployment on the customer's infrastructure, assisted installation, maintained release and upgrade paths, automated backup and recovery, operational health and agreed support. Sell a predictable operating relationship rather than a different employee UI. | The customer, with Loftbox support |
| **Loftbox Enterprise** | Additional fleet and organizational capabilities when customers demonstrate the need: multi-host capacity and management, centralized policy, delegated administration, identity lifecycle, audit export, higher availability and contracted service levels. | The customer, under an enterprise agreement |

Community users retain the core security properties, access to their data, and security fixes. A commercial service can automate and take responsibility for operations; it must not hold a customer's work or model access hostage. Additional proprietary components, if any, have their own explicit licensing boundary.

The first paid offer should be a supported private deployment, not pay-per-token reselling. Customers own their hardware or cloud bill and their model-provider relationship. Price for the supported deployment and capacity, with a defined operating responsibility and support scope; negotiate larger fleets or additional support separately. Test willingness to pay with a real offer (an initial hypothesis is USD 500 per month for a supported small-organization deployment, excluding infrastructure and model usage), not with hypothetical interest or an edition selector in the UI.

The repository currently carries [Apache 2.0](../../LICENSE). Retaining it for the community core is the intended approach, accepting that others may commercially use and redistribute that released code, subject to checking the rights and dependencies before public distribution and establishing a boundary for future commercial components. This strategy does not publish the repository, change the license, introduce entitlements, or promise that any edition is available today.

## 4. Development Priorities

Develop and validate the single-host workplace first. These milestones are ordered by evidence needed to make the product commercially credible, not a commitment to dates or to implementing every future enterprise feature.

| Milestone | What to finish | Evidence that it is valuable |
| --- | --- | --- |
| 1. A useful employee workplace | Reliable sign-in and wake, a useful default agent, durable tasks and files, approvals and stopping, deliverable inspection, browser takeover and recovery across tabs and guest restarts. | An admitted employee completes a real document or web task with a usable result and no operator intervention. |
| 2. An operable appliance | Repeatable dedicated-host installation, understandable preflight and capacity planning, OIDC and provider setup, admin policies, health reporting, documented backup and restore, upgrades and rollback. | An operator other than the author installs it, configures users and models, and restores a workspace from a backup without custom source changes. |
| 3. A pilotable organizational product | Exercise real provider traffic, model cost accounting, workspace isolation, approval and egress policy, resource contention, updates and failure recovery. Supply a small set of useful skills and approved integrations for the pilot's real work. | Several organizations use Loftbox for ordinary recurring tasks, and their IT leads can administer it and understand its limitations. Verify the existing properties with the checks in [PRODUCT.md §14](../../PRODUCT.md#14-verification). |
| 4. Community release and paid deployments | Public deployment and integration documentation, a reproducible release, a maintenance and vulnerability-reporting process, clear commercial support terms, and automated operational tooling driven by pilot needs. | Independent community installs succeed and customers commit to paying for the supported service. |
| 5. Enterprise expansion | Respond to proven fleet, availability, audit and organizational policy needs; keep a single-host installation independently useful. | A customer is willing to fund or purchase capabilities that cannot be delivered well on the existing single-host product. |

Prefer improvements that make both the employee and the operator more successful over adding another agent integration or isolated feature. The initial product does not need proprietary models, a large integration store, a custom workflow-builder UI, a public multi-tenant SaaS, Kubernetes orchestration, or a billing system. Do not build these on speculation. Do not advertise air-gapped operation, compliance certifications, universal tool support, or high availability before those capabilities are implemented and verified.

## 5. Evidence Before Expansion

Measure the outcomes of real use rather than downloads, chat counts or number of supported agents.

- **Activation:** time and operator intervention needed to reach a first useful deliverable after an employee signs in.
- **Repeat use:** whether employees bring recurring real work back to Loftbox and can retrieve or revise the results.
- **Operational effort:** time to deploy, upgrade, diagnose a failure, and recover a workspace, including time spent by Loftbox support.
- **Trust and predictability:** evidence of tenant separation, understandable policy denials, attributable usage and cost, data recovery, and measured capacity under concurrent use.
- **Commercial fit:** a paid pilot or support agreement, what problem made it worth buying, and why the customer would renew instead of self-operating or switching to a hosted alternative.

Start with a small number of design-partner organizations before committing to a specific subscription price or an enterprise platform. Use interviews, supported installations and actual work outcomes to revise the commercial hypothesis. The product is successful when employees depend on it to finish work and their organizations consider it worth operating, not merely when every component works.
