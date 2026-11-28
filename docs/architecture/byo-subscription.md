# Your own account (BYO subscription)

An admin can let a tenant run an agent such as Claude Code or Codex on the user's own subscription instead of a gateway key. This page is the design: what the providers permit, what Loftbox guarantees about the credential, how sign-in works inside a guest, and what is out of scope. `PRODUCT.md` §7.4 records what is built; the build order at the end says which parts exist.

## What the providers permit

Read on 28 Nov 2026. Recheck these pages before changing UI copy or adding a provider.

| Provider | Source | What it says | Consequence for Loftbox |
|---|---|---|---|
| Anthropic | `code.claude.com/docs/en/legal-and-compliance`, "Can customers offer Claude Code in their products?" | Running Claude Code in hosted sandboxes or agent infrastructure is allowed, and does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code". Each end user authenticates as themselves. Third parties may not offer Claude.ai login in their own apps, and "may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." The binary must not be modified. | Run the published `claude` binary with no wrapper flags, let `claude auth login` run Anthropic's own flow, and never read, copy or inject the token. |
| Anthropic | Consumer Terms of Service | Login credentials may not be shared; Pro and Max limits assume ordinary individual use. | One account per user, never shared across tenants. |
| OpenAI | `developers.openai.com/siwc`, "Sign in with ChatGPT", including "Self-hosted VMs" | Open-source clients can use a user's ChatGPT plan through Codex; usage draws from the user's own limits. A paid or remotely hosted app completes OpenAI's interest form. | Self-hosted Loftbox is in scope; a paid hosted deployment needs OpenAI's agreement first. |
| OpenAI | Terms of Use | Account credentials may not be shared or made available to anyone else; rate limits may not be circumvented. | Same rule as Anthropic. |
| Google | Antigravity terms | Personal use, region-limited, no headless or ACP path. | Out of scope. |

Two rules follow, and neither is an admin setting:

- **One account per user.** A subscription signed in inside one tenant's VM belongs to that user. Loftbox has no way to copy a credential between tenants, and no admin surface offers one.
- **The provider's own client, unmodified.** A user-sign-in profile runs the published binary and the provider's own login command. Supported configuration (an environment variable that turns off the auto-updater, which can't work on a read-only Nix store) is fine. A wrapper that adds flags or hides the client's identity is not.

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
| Claude Code (`examples/agents/claude.nix`) | `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY` from the gateway, a wrapped `claude` with `--disallowedTools WebSearch,WebFetch` so P10 holds, telemetry off | `CLAUDE_CODE_EXECUTABLE` is `pkgs.claude-code` itself, unwrapped; `DISABLE_AUTOUPDATER=1` only |
| Codex (`examples/agents/codex.nix`) | a `loftbox` model provider pointing at the gateway, `NO_BROWSER=1`, web search off | no `NO_BROWSER` (it hides the ChatGPT methods), the default OpenAI provider, `cli_auth_credentials_store = "file"` so `auth.json` lands in the vault, updates off |

`NO_BROWSER` matters in both directions: `codex-acp` hides `chat-gpt` when it is set, and `claude-agent-acp` treats it, `SSH_*` and `CLAUDE_CODE_REMOTE` as a remote session and switches to `/login` inside the TUI.

## Sign-in

ACP defines how a client signs an agent in: `initialize` returns `authMethods`, and the client calls `authenticate` with one of them. The two agents use two different method types.

### Terminal methods (Claude Code)

`claude-agent-acp` (0.36.1 in nixpkgs, and 0.100.3 on npm) offers `claude-ai-login` with `type: "terminal"` and `args: ["--cli", "auth", "login", "--claudeai"]`, which ACP defines as "run the agent's own command with these arguments in a terminal, then reconnect". The CLI writes `~/.claude/.credentials.json`, so the terminal has to run as the agent's user with the agent's `HOME`, not as `loft` in the workspace terminal:

- The guest module declares `loft-auth-<name>.socket` on `/run/loft/auth/<name>.sock` (owner `loftd`, mode 0600, `Accept=yes`) and `loft-auth-<name>@.service`, which runs as `agent-<name>` with the agent's environment file and sandbox, and `ExecStart = loftd pty -exec <agent command>`.
- `loftd` serves `GET /auth/<agent>/terminal?method=<id>`. It looks the method up in the agent's own `authMethods` (the browser names a method, never arguments), dials the auth socket, sends one exec frame with that method's `args` and `env`, and then bridges the PTY like `/terminal/ws`.
- `loftd pty -exec` reads the exec frame before starting anything, appends the arguments to its fixed command, adds the variables, and runs the result in a PTY. The binary is fixed by Nix, and the arguments come from the agent itself, running as the same user, so the frame grants nothing the agent didn't already have.
- When the process exits, `loftd` closes its connection to that agent, so the next use runs `initialize` again with the new credential, and sends `authenticated` and a fresh `agents` frame to every tab.

`claude auth login` prints a URL and accepts the code pasted back, so Anthropic's flow completes in the user's own browser and the code goes straight to the CLI. Loftbox only carries keystrokes.

### URL elicitation (Codex)

`codex-acp` 2.12.1 offers `chat-gpt-device-code` only to a client that advertises `elicitation.url`. During `authenticate` it sends `elicitation/create` with `mode: "url"`, the verification URL and a message containing the one-time code, waits for `{action: "accept"}`, then polls until the user finishes, and ends with `elicitation/complete`.

- `loftd` advertises `elicitation: {url: {}}` only to agents on `user` sign-in, and declines form-mode elicitations.
- The URL must be `https` and its host must be in that agent's `signInHosts`, so an agent can't use the sign-in card to send the user anywhere else.
- `loftd` sends `elicitation {agent, requestId, message, url}` to every tab, and the first answer wins, as with permissions. `elicitation/complete` and a closed agent connection both send `elicitation.done {requestId}`.
- `authenticate` runs off the WebSocket read loop, because the elicitation answer arrives on the same socket.

The `chat-gpt` method (browser plus localhost callback) can't work, because the user's browser can't reach the guest's loopback. The workspace UI hides it whenever `chat-gpt-device-code` is offered.

## The vault

The credential files live under the agent's `HOME`, so `HOME` is what gets encrypted. For an agent on `user` sign-in:

| Part | Design |
|---|---|
| Container | `/var/lib/loft/vault/<name>.luks`: a 64 MiB sparse file on the tenant volume holding LUKS2 with one key slot, PBKDF2 at a fixed low iteration count (the key is 256 random bits, so stretching adds nothing and Argon2 would need memory a small guest doesn't have), and ext4 inside it. |
| Mount | `/run/loft/vault/<name>`, which is the agent's `HOME`. While locked it is an empty directory on tmpfs, owned by root with mode 0700, so a locked agent can't write a credential anywhere persistent. |
| Key | 32 random bytes, generated by the browser and stored in its IndexedDB on the workspace origin, keyed by tenant and agent. It travels to `loftd` over `/acp/ws` and from `loftd` to the helper over a socket, and neither writes it down. |
| Helper | `loft-vault.socket` (owner `loftd`, mode 0600, `Accept=yes`) starts `loft-vault@.service` as root, running `loftd vault`. It reads one request (`create`, `unlock` or `reset`, an agent name that must be on `user` sign-in, and the key), runs `cryptsetup` with the key on stdin, makes the filesystem on `create`, mounts it, and gives the root directory to `agent-<name>`. `reset` closes and deletes the container. |
| Lifecycle | Every guest boot starts from a browser action, so a tab is always present to unlock. When the `agents` frame shows a vault `locked`, the UI sends `vault.unlock` with its key. `absent` means no sign-in yet, and the sign-in card creates the vault first. A browser without the key sees `locked` and offers **Sign in again**, which resets the vault. |

What it costs: signing in again on a new browser, or after clearing site data. What it buys: `tenants/<T>/state.img` copied off a stopped host holds ciphertext for every credential, which is L2. It is also why the design keeps the CLI writing its own file: Loftbox holds a disk key, not the provider's token, so it never "stores or intermediates" a session token.

Known limits, recorded rather than hidden:

- The workspace origin is shared by every tenant (§3.4), so two tenants using one browser profile share its IndexedDB, and the JavaScript one tenant's guest serves could read the other's key. Different browser profiles don't share it.
- The operator builds the JavaScript that holds the key. That is L3.
- One key per browser. Keeping a second browser signed in would need a second LUKS key slot, added from a browser that already holds the first.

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
| Continuity | The vault unlocks from any tab that holds the key, idle stop and wake need no new step, and sessions are unaffected. |
| Status and control | The card shows which agent and which account mode. Sign-out resets the vault, and the admin can switch the agent back to gateway at any time. |

## Build order

| Step | Change | Status |
|---|---|---|
| 1 | `userEnv`; the two profiles use the unmodified clients | built |
| 2 | Terminal auth as the agent user: `loft-auth-<name>`, `loftd pty -exec`, `/auth/<agent>/terminal` | built |
| 3 | URL elicitation, `authenticate` off the read loop | planned |
| 4 | The sign-in card in `web/workspace` | planned |
| 5 | The vault: `loftd vault`, `loft-vault` units, `vault.*` messages, `HOME` on the mount | planned |
| 6 | A check that a stopped tenant image holds no plaintext credential | planned |
| 7 | One egress source address per slot | planned |
