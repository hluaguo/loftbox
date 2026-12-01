# Verification

`loftdev check --local` runs the native test suite without Nix or a VM. `loftdev check` adds the Nix build and evaluation checks, `loftdev check host` runs end-to-end assertions against a live host, and `loftdev e2e` runs the browser suite independently. `--fast` stops after the unit and component tests. `PRODUCT.md` §14 lists what the host run asserts.

## `loftdev check`

In order: lint ([lint.md](lint.md)), the lint rule self-tests (the `lint/` module's Go tests plus the `loft-oxlint` fixtures), `go test -p 1 ./...`, `pnpm test` in `agent/`, `claude/`, `codex/` and the four web apps, headless Playwright (`loftdev e2e`), the pi-ai and `prices.json` pin, the gateway end-to-end test (pi-ai against the gateway on all three served formats, using the stub provider), `loftdev smoke --stub`, then the Nix checks: prove the Git-filtered flake excludes ignored developer secrets and lab files, build every `checks.<system>`, evaluate every host configuration, and confirm that every slot shares one runner, that `slots.nix` agrees with `internal/shared/addr`, and that 2048 MiB of guest RAM is refused (P9). Each step prints its duration, then the total.

Run it before finishing any change. It does not touch KVM, read `.dev.env` or make paid requests. Nothing else runs it: there is no CI on this repository, so the gate is local ([devex.md](devex.md)).

## Smoke suites

Run inside the dev shell with the built `loftdev` binary:

| Command | Upstream |
|---|---|
| `loftdev smoke all` | All offline suites below, excluding live DeepSeek |
| `loftdev smoke gateway` | Shared stub provider, three native formats |
| `loftdev smoke deepseek --stub` | Scripted DeepSeek fixture |
| `loftdev smoke oidc` | Local signed identity fixtures |
| `loftdev smoke agents` | Packaged Claude Code and Codex with text-only stub |
| `loftdev smoke deepseek` | Real billed DeepSeek Flash requests |

The model checks host the real gateway and the shared Go stub in-process on ephemeral loopback ports, with fresh private state outside the checkout. Only the standalone dev VM needs a separate `stub-provider` service. Both gateway smoke and the VM read the same synthetic model catalog (`cmd/loftdev/stub-models.json`). Clients get a virtual key and an empty home, and inherit no provider credentials or runtime overrides. Every run closes its listeners and database, and removes its private directories including client homes and credentials. Ordinary `loftdev check` runs the gateway and DeepSeek fixture suites plus the OIDC unit tests; `smoke all` adds the optional packaged-agent check.

## `loftdev smoke deepseek [--stub]`

Run this separately when you want to exercise a real upstream. Put `DEEPSEEK_API_KEY=<your key>` in the ignored `.dev.env` at the checkout root, then run `loftdev smoke deepseek` inside the dev shell. No VM, Nix build or provider setup in the admin UI is needed. Missing or empty credentials fail before any build or request. The legacy commands `loftdev smoke` and `loftdev smoke --stub` still work.

The test starts a fresh local gateway, loads the pinned `deepseek-flash` catalog entry and issues a virtual key for just that model with a $0.01 budget. The pi-ai client uses the generated `models.json` and virtual key. It runs the following chain:

1. Two streamed requests check a function call, a fixed synthetic tool result and a final answer.
2. Two more requests through the actual `Agent` and `createAcpApp` (using the ACP SDK client in-process) initialize a session in ask mode, approve exactly one predetermined file write in an empty temporary workspace, verify the file content and ACP delivered-file location, stream the final answer and verify the usage update. All shell commands and unrelated writes are refused; no MCP servers are attached.
3. Close and reopen the SQLite store and ACP app, list and load the saved session, and verify its replay does not issue an inference request. One last model request verifies that a follow-up remembers the prior file content.
4. Require five successful, priced gateway request-log rows. Reconcile non-cached input, cached input, output and catalog-based cost across pi-ai, the ACP agent's stored usage and the gateway. Cache usage is reported when present; a live cache hit is not required.

The smoke-specific pi-ai configuration disables thinking, caps each response at 128 output tokens, sets 90-second request deadlines and disables retries. It limits the ACP phase to three requests and does not alter the ordinary agent configuration.

With `--stub`, the same chain uses a local DeepSeek-compatible streaming fixture and a dummy upstream key. This verifies credential replacement, routing and cached-token metering through the real gateway without reading `.dev.env` or making paid requests. `loftdev check` includes this mode automatically; `check --fast` skips it with the other gateway end-to-end test.

The upstream key only goes to the temporary gateway's private credential file, not to the client, Nix or the dev VM. Temporary state and processes are removed on completion, including failure. The command reports recorded token counts and catalog-based cost, not provider response bodies. This consumes real API credits; ordinary `loftdev check` and `loftdev check --fast` remain deterministic and never read `.dev.env`.

## Live workspace smoke

For an interactive smoke of the actual workspace UI, rather than the isolated model smoke, stop any running dev VM and run `loftdev up --deepseek`. This uses the same `.dev.env` key and the real VM, gateway and guest with the browser UI. The command automatically grants `deepseek-flash` to the demo accounts and prefers it for new tasks. Open `http://portal.loftbox.localhost:8080`, sign in as `alice@loftbox.test` with password `loftbox`, then create a new Loft task and verify the model is `deepseek-flash`. Try a short prompt that creates an editable Office document, approve the tool call and open the file preview. The admin Activity page must show successful DeepSeek requests and their metered cost. Use `loftdev down` when finished, and plain `loftdev up` to return to the offline stub without losing the workspace.

## `loftdev smoke oidc`

Runs the real portal's OIDC flow against local signed identity fixtures. All four presets (Google, Microsoft Entra, generic and Dex) must admit the expected user and admin, establish a workspace entry session, derive the tenant from issuer and subject, provision the tenant's volume and gateway key, and refuse an account outside the configured admission policy. Discovery and callback errors are covered as well. The tests run in `loftdev check` and `check --fast`; no provider registration, credentials or external login is needed. The fixture cannot prove that a real organization's OAuth client, redirect URI, consent or group mapping is configured correctly. The Dex login on a booted dev host is covered by `check host`; Google/Entra/generic production login requires the configured IdP and user.

## `loftdev smoke agents`

This opt-in check builds the actual pinned Claude Code and Codex agent packages and profile dependencies from `examples/agents/` and the example host. Unlike the default agent smoke it launches `loft-claude` and the published Codex adapter over ACP stdio. It first runs the Loftbox sign-in/vault fixture tests, then verifies each agent's clean-home `initialize` and sign-in method in user mode (Claude's terminal method and Codex's ChatGPT device-code method). It never calls `authenticate`.

In gateway mode it uses separate private homes, empty workspaces outside the checkout (in a private temporary directory under the user's Loftdev cache, or an external temporary directory) and a virtual gateway key, launches each profile with its format-compatible model, creates an ACP session and streams a text-only answer. The gateway must meter at least one successful request per selected model. The local provider fixture never requests tools, and the smoke client rejects every permission. Existing account credentials and homes are not inherited. The gateway policy stays unchanged and no model request reaches a real provider.

The default fixture ids are `claude-sonnet-4-5` (Anthropic Messages) and `gpt-6.2-sol` (OpenAI Responses), also the example host's default GPT. [OpenAI's model catalog](https://developers.openai.com/api/docs/models) lists GPT-6.2 Sol and Astra, and both are already priced in the pinned pi-ai catalog. Codex CLI 0.172.0 (the upstream native package pinned in Nix) passes with both GPT-6.2 models and with GPT-5.2, which previously sent a refused freeform custom tool with the older CLI. No gateway tool policy was loosened. Use `--claude-model <id>` or `--codex-model <id>` to test a different pinned model of the matching format without spending API credits.

```bash
loftdev smoke agents --list-models
loftdev smoke agents
loftdev smoke agents --codex-model gpt-6.2-astra
```

`--list-models` reads the same embedded priced catalog used for entitlement and metering; it does not build the agents, make a request to the provider's authenticated model-list endpoint or guarantee that any given account has access to every id. These checks are not real Claude or ChatGPT subscription logins, nor a full guest boot. Run the prompt checks explicitly, because Claude Code is an optional unfree package.

## `loftdev check --local`

Runs every step of `loftdev check` up to the Nix checks, including headless Playwright, the pi-ai pin, gateway end-to-end and DeepSeek fixture smoke. With Go, Node, pnpm and Chromium installed on Linux, this runs directly from the checkout without any Nix invocation, VM, KVM device or external credentials. The full `loftdev check` is still the pre-finish gate; the local mode is for development and environments without Nix access.

## `loftdev check --fast`

Runs `lint --only go`, `lint --only web`, the lint rule self-tests, `go test -p 1 ./...` and the agent and four app test suites, then stops. When Nix is on `PATH` it also runs `nix build .#loftbox-vet --no-link`, which proves the vet `vendorHash` and the lint module's dependency set ([nix.md](nix.md)). Combine `--local --fast` to skip even that build. It does not repeat a web app suite or the `loft-oxlint` self-tests while their inputs match the last pass ([tooling.md](tooling.md)). It prints the steps it skipped and why: headless Playwright, the pi-ai pin, the gateway end-to-end test and fixture smoke, and the rest of the Nix checks. Use it while iterating; the full `loftdev check` is still the one that proves a change is ready.

## `loftdev e2e`

Run directly on Linux after building `loftdev` (the dev shell is optional):

```bash
loftdev e2e
loftdev e2e --project=portal
loftdev e2e --project=admin
loftdev e2e --project=workspace --grep "approval|queued"
loftdev e2e --project=desktop
loftdev e2e --list
```

The suite uses the pinned Playwright runner in the independent `web/e2e/` pnpm workspace. `loftdev` builds the four production Vite bundles and compiles the two Go fixture test binaries in `.lab/e2e/fixtures/` with the `browser` build tag. Each case starts its own fixture process on ephemeral loopback ports and gets a new Chromium context, fresh databases, session logs, workspace files and synthetic identity data. The fixture exits on stdin closure and its temporary directory is removed when the case ends. No development VM or real service is touched.

The portal fixture uses real portal and gateway handlers, a local signed OIDC provider, a synthetic VM lifecycle and a workspace landing page behind the real forward-auth and entry flow. The guest fixture uses the real `loftd` handler, ACP socket manager, persisted session store, file and routine APIs, PTY and desktop WebSocket bridge. A scripted local ACP agent, Cua health response and RFB peer replace external agent inference and Xvnc. The fixture's routing stands in for Caddy and adds the fresh test workspace credentials. Tests drive the compiled apps through real HTTP and WebSockets, not injected app components or replacement API clients. Selected error and disconnect paths explicitly interrupt individual requests. External HTTP requests and uncaught page errors fail the tests.

| Project | Covered paths |
|---|---|
| `portal` | Sign-in, real callback and origin-scoped cookies, sign-out, ordinary versus admin access, rejected identities, wake and queue recovery |
| `admin` | Six destinations and browser history, tenant filters, suspension/resumption/deletion, failure recovery, agent sign-in and overrides, model prices/names, defaults and per-tenant budgets, entitlements, egress rule changes, session cancellation and backup download, activity filters |
| `workspace` | Prompt streaming/replay, drafts and task search/settling, multi-tab approvals, deny and guidance, model/mode changes, plan and queue handling, stop/retry/reconnect, clarifications, Markdown and find, uploads and collision/error/race cases, file browsers and previews/downloads, marketplace and agent selection, routines and PTY, focus, geometry and desktop/compact layout |
| `desktop` | Real noVNC/RFB handshake, exclusive control across tabs, iframe rendering under the production CSP, takeover and hand-back, failed wake recovery |

The suite also replaces the old manual Chromium layout runner: it checks composer geometry at 1498/1440/1280/1100/1024 and 390 px, reachable Stop and Queue controls, resizer minima, idle motion and file-refresh focus. The existing `pnpm --dir web/workspace test:browser` command runs the workspace and desktop Playwright projects.

The following pre-existing browser defects have individual **expected-failure** cases (with the reason in the test). Their intended assertions remain in the suite; an unexpected pass fails the gate so the annotation can be removed once the defect is fixed.

- Admin inline price editing does not focus the input when opened with the keyboard.
- Pointer activation of a rotated starter suggestion can lose the click when the hover preview changes the layout.
- The conversation intercepts pointer clicks on the task-rail action menu; the keyboard path works.
- Escape in a full-screen file preview leaves the file tab instead of retaining its selection.
- Ask to revise attaches the file but fails to transfer keyboard focus to the composer.

Chromium comes from the dev shell. Outside it, set `LOFTBOX_CHROMIUM` to an installed browser (for example `google-chrome`), or install Playwright's Chromium once with `pnpm --dir web/e2e install --frozen-lockfile` and `pnpm --dir web/e2e exec playwright install chromium`. Headless is the default, with two workers (one when less than 4 GiB is available) and no retries. An assertion that reaches an explicitly expected failure passes `knownDefect`, a 2 s timeout, so a known defect does not hold a worker for the full 8 s.

The HTML report is `.lab/e2e/report/index.html`; screenshots, per-case error context and retained traces for unexpected failures live under `.lab/e2e/results/`. Open a trace with `pnpm --dir web/e2e exec playwright show-trace <trace.zip>`. The browser checks do not prove live KVM isolation, Caddy/TLS routing, a real IdP or provider, or the real desktop image. They complement the unit, model smoke and live host checks below.

## `loftdev check host`

Run against a running dev VM or a deployment, with `--real` to include the assertions that need a live provider. The scripted ACP checks explicitly select the stub model; the pi-ai format and caching check uses only the stub models unless `--real` is given. It covers what unit tests cannot: isolation between two tenants, header stripping, the origin boundary, guest egress refusals, guest loopback, agent turns through `/acp/ws`, agent policy and egress identities, the per-slot user boundary (each bound slot's unit reports its own user, and one slot's user, another slot's user and the shared `microvm` user read that slot's `loftd.key` as their identities allow), budgets, admission and suspend, slot queueing and data survival, computer use through a stock Cua client, and the desktop viewer's RFB handshake through `/desktop/ws` on the real Xvnc (which speaks 3.3, not 3.8).

It lives in `cmd/loftdev/check_host.go` and nothing automates it, so it is the part of verification most likely to rot.

## When to run what

| Change | Run |
|---|---|
| Anything | `loftdev check` |
| Everyday development, or no Nix access | `loftdev check --local` |
| Quick native iteration | `loftdev check --local --fast` |
| Real model integration | `loftdev smoke` with a local DeepSeek key |
| Gateway and ACP smoke without a provider key | `loftdev smoke --stub` |
| OIDC preset integration | `loftdev smoke oidc` |
| Actual packaged Claude Code and Codex agents | `loftdev smoke agents` |
| One Go package or app | `loftdev test <pkg>` ([tooling.md](tooling.md)) |
| Guest-visible: `loftd`, guest module, setup, gate, agent | `loftdev up`, then `/status` on the guest, then `loftdev check host` |
| Portal, gateway, egress, deployment | `loftdev up`, then `loftdev check host` |
| `web/` | `loftdev lint --only web` for typecheck, `loftdev check` for tests; `pnpm --filter @loftbox/workspace dev` from `web/` to iterate in a browser ([tooling.md](tooling.md)) |

## Manual probes

`loftdev check host` covers most of what a boot proves. These are extra observations that need a live
guest or host, each with the expected result. Run them after `loftdev up` and `/status`.

```text
loftdev ssh 'nft list chain inet loft output | sed -n "1,5p"'
     oif lo tcp dport 8000 meta skuid != 901 drop  must come before
     ct state established,related accept

loftdev ssh 'setpriv --reuid 901 --regid 901 --clear-groups curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8000/status'
     200  the Cua server is alive and loftd's uid may reach it

loftdev ssh 'setpriv --reuid $(id -u loft) --regid $(id -g loft) --clear-groups curl -sS -m2 http://127.0.0.1:8000/status'
     curl: (7) Couldn't connect to server  the same request refused for another uid

loftdev ssh 'df -h /tmp /run | tail -2; journalctl --disk-usage; ss -xl | grep -c loft'
     tmpfs sizes are the 1024 MiB in the guest module, the journal is capped, and each
     loft-* socket carries MaxConnections rather than accepting without a bound

nix build .#nixosConfigurations.dev.config.system.build.toplevel && nix path-info -Sh ./result
     the closure size of the dev host's configuration

loftdev ssh 'mount | grep -c /run/loft/vault; ls -ld /var/lib/loft/vault'
     one mounted vault per signed-in agent, containers 0600 root in a 0711 root directory
```

The per-slot boundary from `docs/architecture/tenancy.md` is a boot check because it is a kernel
permission, not an assertion. While two tenants are bound, `loftdev check host` reads one bound
slot's `loftd.key` as three identities, and asserts `systemctl show -p User` on each bound
`microvm@slot-<n>.service`. It runs inside the agent-policy step, which rebinds both tenants, before
that step restores the policy. A regression fails with `slot 1 (loftbox-slot-1) read slot 0's key
/var/lib/loftbox/slots/0/config/loftd.key: the per-slot user boundary regressed`; a slot whose unit
is not loaded is skipped with the reason instead of passing. Each identity runs with
`setpriv --init-groups`, not `--clear-groups`: `slots/<n>` is `2750 loftbox-portal:loftbox-vm` and
the slot user's `loftbox-vm` membership is what lets it search that parent, so a cleared-group
identity is refused at `slots/<n>` and proves nothing about the key. To reproduce one identity by
hand:

```text
loftdev ssh 'setpriv --reuid loftbox-slot-1 --regid loftbox-slot-1 --init-groups cat /var/lib/loftbox/slots/0/config/loftd.key; echo $?'
     Permission denied, exit 1  while slot 0 is bound; the other slot's user still searches
     slots/0 through loftbox-vm, so what refuses it is the config directory and the key
```

The tenant volume stays readable across slots (`0660 loftbox-vm`) and is recorded as the next
finding in `docs/architecture/tenancy.md`; everything else about a bound slot is now per-slot.
