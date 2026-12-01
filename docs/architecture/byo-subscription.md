# Your own account (BYO subscription)

An admin can let a tenant run an agent such as Claude Code or Codex on the user's own subscription instead of a gateway key. This page is the design: what the providers permit, what Loftbox guarantees about the credential, how sign-in works inside a guest, and what is out of scope. `PRODUCT.md` §7.4 records what is built; the build order at the end says which parts exist.

## What the providers permit

OpenAI and Google read on 28 Nov 2026, Anthropic on 1 Dec 2026. Recheck these pages before changing UI copy or adding a provider.

| Provider | Source | What it says | Consequence for Loftbox |
|---|---|---|---|
| Anthropic | `code.claude.com/docs/en/legal-and-compliance`, "Can customers offer Claude Code in their products?" | Running Claude Code in hosted sandboxes or agent infrastructure is allowed, and does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code". Each end user authenticates as themselves. Third parties may not offer Claude.ai login in their own apps, and "may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." The binary must not be modified, and no authentication method built into it may be removed, disabled or restricted. Customers "may not pay for, resell, or intermediate Claude usage on their end users' behalf". | Run the published, unmodified `claude` binary, let `claude auth login` run Anthropic's own flow, offer both of its methods, and never read, copy or inject the token. Who may pay for `gateway` usage is for the operator to settle with Anthropic. |
| Anthropic | The same page, "Authentication and credential use", and `code.claude.com/docs/en/agent-sdk/overview` | Developers of products, "including those using the Agent SDK", "should use API key authentication". "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK." | **Open question.** `loft-claude` uses the Agent SDK to run the unmodified binary, as the `claude-agent-acp` adapter before it did, and which of the two statements governs `user` sign-in is not settled. Get Anthropic's answer before offering `user` sign-in for Claude to anyone outside your own organization. |
| Anthropic | Consumer Terms of Service | Login credentials may not be shared; Pro and Max limits assume ordinary individual use. | One account per user, never shared across tenants. |
| OpenAI | `developers.openai.com/siwc`, "Sign in with ChatGPT", including "Self-hosted VMs" | Open-source clients can use a user's ChatGPT plan through Codex; usage draws from the user's own limits. A paid or remotely hosted app completes OpenAI's interest form. | Self-hosted Loftbox is in scope; a paid hosted deployment needs OpenAI's agreement first. |
| OpenAI | Terms of Use | Account credentials may not be shared or made available to anyone else; rate limits may not be circumvented. | Same rule as Anthropic. |
| Google | Antigravity terms | Personal use, region-limited, no headless or ACP path. | Out of scope. |

Two rules follow, and neither is an admin setting:

- **One account per user.** A subscription signed in inside one tenant's VM belongs to that user. Loftbox has no way to copy a credential between tenants, and no admin surface offers one.
- **The provider's own client, unmodified.** A user-sign-in profile runs the published binary and the provider's own login command. Supported configuration (an environment variable that turns off the auto-updater, which can't work on a read-only Nix store) is fine. The options Anthropic's Agent SDK passes to its own binary are part of that client. A wrapper that adds flags or hides the client's identity is not.

## Guarantees

| Level | Guarantee | Status |
|---|---|---|
| L1 | No host-side database, config, log or admin page holds the credential. Provider traffic goes from the guest through the egress proxy, never through the gateway. | holds today: `loft-setup` writes no gateway key into a user-sign-in agent's environment, and the portal and gateway never see the traffic |
| L2 | A tenant image copied while the VM is stopped does not contain the credential in plaintext. | the vault, below |
| L3 | Host root on a running host cannot read the credential. | **out of scope.** Caddy terminates TLS on the host, host root can read guest memory, and the operator builds the guest image and the JavaScript that holds the vault key |

The admin can still see *that* a tenant uses its own account and which provider: the agent's policy is the admin's setting, and the egress audit logs the provider's hosts for that agent. That stays, because `signInHosts` is how the egress proxy knows what to allow (P5).

## Profiles

An agent has one package and two environments. `env` applies when the admin puts the agent on `gateway` sign-in; `userEnv` applies on `user` sign-in and replaces `env` entirely. With no `userEnv`, `loft-setup` falls back to `env` minus every entry that references the gateway, which is what it did before `userEnv` existed.

| Agent | `env` (gateway) | `userEnv` (user) |
|---|---|---|
| Claude Code (`examples/agents/claude.nix`) | `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY` from the gateway, telemetry off; `loft-claude` turns `WebSearch` and `WebFetch` off so P10 holds | `DISABLE_AUTOUPDATER=1` only |
| Codex (`examples/agents/codex.nix`) | a `loftbox` model provider pointing at the gateway, web search off | the native OpenAI provider, `cli_auth_credentials_store = "file"` so the credential stays in the vault, updates off |

In both modes `loft-claude` starts `pkgs.claude-code` itself, unwrapped.

Both Codex sign-in modes use the same published CLI and companion binaries, pinned by the optional profile in `nix/packages/codex-cli.nix`. CLI 0.172.0 supports GPT-6.2 without changing Loftbox's gateway tool policy.

`loft-codex` offers native device sign-in and account management only in personal mode. Its app-server launch configuration is derived from the same gateway environment that Loftbox passes to `loft-agent`. See [Codex app-server](codex.md).

## Sign-in

ACP defines how a client signs an agent in: `initialize` returns `authMethods`, and the client calls `authenticate` with one of them. The two agents use two different method types.

### Terminal methods (Claude Code)

`loft-claude` offers `subscription-login` and `console-login` with `type: "terminal"` and `args: ["--cli", "auth", "login", "--claudeai"]` or `"--console"`, which ACP defines as "run the agent's own command with these arguments in a terminal, then reconnect". The CLI writes `~/.claude/.credentials.json`, so the terminal has to run as the agent's user with the agent's `HOME`, not as `loft` in the workspace terminal:

- The guest module declares `loft-auth-<name>.socket` on `/run/loft/auth/<name>.sock` (owner `loftd`, mode 0600, `Accept=yes`) and `loft-auth-<name>@.service`, which runs as `agent-<name>` with the agent's environment file and sandbox, and `ExecStart = loftd pty -exec <agent command>`.
- `loftd` serves `GET /auth/<agent>/terminal?method=<id>`. It looks the method up in the agent's own `authMethods` (the browser names a method, never arguments), dials the auth socket, sends one exec frame with that method's `args` and `env`, and then bridges the PTY like `/terminal/ws`.
- `loftd pty -exec` reads the exec frame before starting anything, appends the arguments to its fixed command, adds the variables, and runs the result in a PTY. The binary is fixed by Nix, and the arguments come from the agent itself, running as the same user, so the frame grants nothing the agent didn't already have.
- When the process exits with 0, `loftd` closes its connection to that agent and opens a new one, so `initialize` runs again with the credential the CLI has just written.
- It then asks that connection for one `session/new` with the same `cwd` and `mcpServers` a real session gets, and throws the answer away: nothing is registered in the manager, nothing is written to the session log, and no `session` or `sessions` frame is sent. That call is the proof that the credential works, and only when it succeeds does `loftd` clear `needsSignIn` and send `authenticated` with `ok: true` plus a fresh `agents` frame, which reports the agent `connected` on the connection the probe opened and `loftd` keeps for the next session. `authenticate` ends the same way on the connection it already holds, with no reconnect in between.
- If the probe fails, or the process exits non-zero, the frame says `ok: false`, `needsSignIn` stays set, and the `agents` frame still carries the agent's `authMethods`, so the card keeps its methods and the user can try again. The probe runs under its own bounded timeout, so an agent that never answers cannot hold the request open, and the agent's error text only reaches the journal: the UI is told that sign-in did not finish, not what the provider said.

`claude auth login` prints a URL and accepts the code pasted back, so Anthropic's flow completes in the user's own browser and the code goes straight to the CLI. Loftbox only carries keystrokes.

### URL elicitation (Codex)

`loft-codex` offers `chat-gpt-device-code` (Continue with ChatGPT) only to a client that advertises `elicitation.url`. Its app-server starts native `chatgptDeviceCode` authorization. ACP URL elicitation carries the provider's verification URL and one-time code; the native client handles polling, token storage and refresh. The adapter waits for the matching account-login completion event and verifies `account/read`, then sends `elicitation/complete`. Cancellation, including after the browser link opens, cancels that same native login attempt.

- `loftd` advertises `elicitation: {url: {}}` only to agents on `user` sign-in, and declines form-mode elicitations.
- The URL must be `https` and its host must be in that agent's `signInHosts`, so an agent can't use the sign-in card to send the user anywhere else.
- `loftd` sends `elicitation {agent, requestId, message, url}` to every tab, and the first answer wins, as with permissions. `elicitation/complete` and a closed agent connection both send `elicitation.done {requestId}`.
- `authenticate` runs off the WebSocket read loop, because the elicitation answer arrives on the same socket.

A localhost callback cannot reach the guest from the user's browser, so the adapter offers the device-code method rather than a callback relay or token transfer. The optional account extension lets loftd check signed-in state, email, plan and quota via the agent, independently of task discovery. Sign-in verification for this extension does not create a probe thread. **Disconnect** calls native logout, invalidates the agent connection, and preserves the encrypted home and task history. The provider's own usage/settings page handles subscription purchases and changes.

## The vault

The credential files live under the agent's `HOME`, so `HOME` is what gets encrypted. For an agent on `user` sign-in:

| Part | Design |
|---|---|
| Container | `/var/lib/loft/vault/<name>.luks` on the tenant volume (directory mode 0711, file 0600, both root): a 256 MiB sparse file holding LUKS2 with one key slot, PBKDF2 at 1000 iterations (the key is 256 random bits, so stretching adds nothing and Argon2 would need memory a small guest doesn't have), and ext4 inside it. |
| Mount | `/run/loft/vault/<name>` is the agent's `HOME` in its env file. While locked it is an empty tmpfs directory owned by root with mode 0700, so a locked agent can't write a credential anywhere persistent, and `loftd` refuses to start it. The agent and sign-in units list it in `ReadWritePaths` with a `-` prefix; the workspace terminal can't see `/run/loft/vault` or `/var/lib/loft/vault`. |
| Key | 32 random bytes from `crypto.getRandomValues`, unpadded base64url, kept in IndexedDB (`loftbox-vault`) on the workspace origin under the agent's `vaultId`, which is a hash of tenant and agent so two tenants in one browser profile don't overwrite each other's keys. It travels to `loftd` in a `vault.*` message and from `loftd` to the helper over a socket, and neither writes it down. |
| Helper | `loft-vault.socket` (`/run/loft/vault.sock`, owner `loftd`, mode 0600, `Accept=yes`) starts `loft-vault@.service` as root, running `loftd vault`. It reads one request (a JSON line with `op` and `agent`, then the key), refuses an agent that isn't on `user` sign-in in `/run/loft/agents.json`, and runs `cryptsetup` with the key on stdin. `create` formats, opens, runs `mkfs.ext4` and mounts; `unlock` opens and mounts; `reset` unmounts, closes and deletes the old container, then creates a new one with the new key. Every open uses a fresh mapper name and every close is `--deferred`, so a reset never waits on an agent that still has a file open. The unit has no mount namespace (a Nix assertion), because the mount must be visible to the whole guest. |
| Lifecycle | `loft-setup` reconciles `/var/lib/loft/vault` before anything can mount it: it removes `<name>.luks` only for a name the tenant no longer configures, or configures on `gateway` sign-in, because an agent the admin removed or moved back to the gateway must not inherit an old subscription login when that name comes back. A name the tenant still configures on `user` sign-in keeps its container even when this guest's agent set does not provide its package, because a rollout, a typo or a temporarily disabled package must not throw away that user's credential and history. A container that can't be removed fails setup: it is a credential left behind. `loft-setup.service` runs before `loftd`, `loft-vault.socket` and every agent socket, so nothing of that directory is mounted at this point and no unmount is needed. It also creates the locked target `/run/loft/vault/<name>` only when it is missing, and never chowns or chmods one that exists: a second run of setup (an operator restarting the unit) happens with the vault mounted, and touching the mount root would take the agent's `HOME` away from `agent-<name>` until the vault is reset, because `unlock` returns early on an already mounted vault. Every guest boot then starts from a browser action, so a tab is always present. On each `agents` frame the UI handles every agent with a `vaultId`: `absent` creates the vault with the stored key or a new one, `locked` unlocks it with the stored key, and a locked vault without a stored key, or one the key doesn't open, puts **Sign in again** on the sign-in card, which sends `reset` with a new key after the confirmation that names what it deletes. After `create` or `reset`, `loftd` connects the agent and marks it `needsSignIn`, so the card shows its methods straight away. Every `vault.*` message ends in a `vault` reply (the asking tab on failure, every tab on success) and a fresh `agents` frame to every tab, because the vault is guest-wide state: a tab that lost a `create` race is told `exists` with nothing of its own to fall back on, and a watching tab still has to learn the vault is open. |

What it costs: signing in again on a new browser, or after clearing site data. What it buys: `tenants/<T>/state.img` copied off a stopped host holds ciphertext for every credential, which is L2. It is also why the design keeps the CLI writing its own file: Loftbox holds a disk key, not the provider's token, so it never "stores or intermediates" a session token.

Known limits, recorded rather than hidden:

- The workspace origin is shared by every tenant (§3.4), so the JavaScript one tenant's guest serves could read another tenant's keys from the same browser profile. Different browser profiles don't share them.
- The operator builds the JavaScript that holds the key. That is L3.
- One key per browser. Keeping a second browser signed in would need a second LUKS key slot, added from a browser that already holds the first. Today, **Sign in again** in the second browser resets the vault and signs the first one out.
- The old plaintext `HOME` under `/var/lib/loft/agents/<name>` stays where it was. Credentials written there before the vault existed are not moved or deleted, and `loft-setup` reconciles only `/var/lib/loft/vault`, so removing an agent or moving it to `gateway` leaves that directory alone.
- Removing an agent, or moving it to `gateway`, deletes its container, so re-adding that name on `user` sign-in starts from an empty vault instead of the previous owner's login: the next `agents` frame reports `absent`, creates a container with the browser's stored key or a new one, and the empty vault puts that agent's sign-in methods on the card. Moving to `gateway` and back therefore costs a sign-in, which is the point.

## Ban risk on one host

The risk is behavioural and lands on the user's account. What raises it is many consumer accounts reaching a provider from one IP on a datacenter ASN, logins in bursts, and one account used from several places at once. A server on its own is not the problem. In order:

1. **One subscription shared across tenants:** a terms breach and the most likely ban. Loftbox has no way to do it.
2. **Many tenants, each with their own account, on one egress IP:** not a breach, but accounts cluster, and one abusive tenant can drag the shared address down.
3. **One user, own account, own VM:** about the same as running Claude Code or Codex on a VPS.

Mitigations, in order of value:

- **One source address per slot.** Bind the egress proxy's outbound connections for a tenant to an address of its own, for example from the host's IPv6 /64, and keep the gateway's API-key traffic on a different address, so a flagged account can't take down an admin-bought key.
- **No fingerprint changes.** Don't strip or fake client identifiers, and don't rotate proxies.
- **Say whose account it is.** The UI says "using your own account" wherever spend would normally show, and points a suspended user back to the admin's gateway agents.

The per-slot source address is not built. It needs IPv6 egress on the host, which Loftbox does not configure yet.

## Feature gate

| Question | Answer |
|---|---|
| Real work | People with a Claude or ChatGPT plan can use it in the workspace without the admin buying API capacity. |
| Barrier | Off by default. When on, it adds one sign-in card per agent and nothing for gateway agents. |
| General or specific | General: any ACP agent with a terminal or URL-elicitation method works. Profiles are per agent. |
| Owner | Core, because it is the ACP client's `authenticate` path and the guest's storage. |
| Rich interaction | No. A card, a terminal and a link. |
| Continuity | The vault unlocks from any tab in the browser that holds the key, idle stop and wake need no new step, and sessions are unaffected. |
| Status and control | The card shows which agent and which account mode. **Sign in again** resets the vault, and the admin can switch the agent back to gateway at any time. Codex exposes a separate native disconnect action that keeps the encrypted home and task history, and reports its plan and quota windows. |

## Build order

| Step | Change | Status |
|---|---|---|
| 1 | `userEnv`; the two profiles use the unmodified clients | built |
| 2 | Terminal auth as the agent user: `loft-auth-<name>`, `loftd pty -exec`, `/auth/<agent>/terminal` | built |
| 3 | URL elicitation, `authenticate` off the read loop | built |
| 4 | The sign-in card in `web/workspace` | built |
| 5 | The vault: `loftd vault`, `loft-vault` units, `vault.*` messages, `HOME` on the mount | built |
| 6 | A check that a stopped tenant image holds no plaintext credential | planned |
| 7 | One egress source address per slot | planned |
| 8 | Native Codex app-server adapter, account discovery, login cancellation, logout and subscription usage | built |
