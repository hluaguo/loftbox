# Connected apps

**Priority:** 2 · **Status:** Proposed

## Outcome

A user connects the work accounts they already use, such as Google Drive, Gmail or Slack, and can then ask an agent to work with that data. Connecting an app should be a product interaction, not a configuration task.

Today the Marketplace lists web apps and admin-configured stdio MCP connectors. Adding a catalog item pins it in the browser; it does not grant access, and authentication is the connector's responsibility ([PRODUCT.md §7.5](../../PRODUCT.md#75-workspace-ui)). This proposal adds a real connection lifecycle rather than renaming the existing **Add** action.

## First release

- Start with a small set of admin-provided connectors. Marketplace distinguishes available, connected, sign-in required and unavailable apps from simple bookmarks.
- Show the account and requested access before connection. Support the connector's provider sign-in flow, reconnect when authentication expires, and disconnect a connected account.
- Make connected apps discoverable in the composer and usable by supported agents through MCP. Use in a task still lets the user review the prompt before sending.
- Keep the browser-takeover path for sites which have no connector. Do not require every app in the catalog to implement MCP.

## Feature gate

| Question | Answer |
|---|---|
| Real work | Find source documents, collect information from work apps and produce deliverables from that context. |
| Setup | Choose an app and sign in through its supported flow; no manual endpoint or token entry for ordinary users. |
| General scope | A common connection lifecycle, not hardcoded Gmail, Slack or business-specific workflows in Core. |
| Ownership | Core owns the curated catalog, connection state and agent availability. Connectors/MCP Apps own provider-specific sign-in, scopes, tools and data. |
| Presentation | Connect and manage in Marketplace; rich provider-specific interactions belong in MCP Apps, not new permanent workspace panes. |
| Continuity | Connection state belongs to the tenant, not a browser bookmark; it survives reloads and permitted workspace restarts. |
| Control | Users can inspect accounts/scopes, disconnect, and see authentication or policy failures. Task permissions remain in the normal approval surface. |

## Decisions before implementation

Choose the initial providers, supported authentication and credential storage, connector identity and scope model, how changed connections reach already-running ACP sessions, and revocation behaviour. Credentials must not enter prompts, transcripts, gateway logs, Git or Nix. Preserve the existing tenant, agent and egress boundaries and [P1–P10](../../PRODUCT.md#1-properties); any new credential handling needs an explicit design rather than assuming that every connector has the same sign-in model.

## Done when

- A user can connect an offered application, start an ordinary task using its permitted data, and see the correct state after reopening the workspace.
- An expired or disconnected account is shown truthfully and cannot continue to grant access.
- Admin policy still controls connector availability; one tenant's connection never exposes another tenant's data or credentials.
