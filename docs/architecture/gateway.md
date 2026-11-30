# Gateway

`gateway/` is linked into `loftbox gateway`: an inference listener on each TAP host address, and a control listener on loopback. It never translates between formats and never decodes messages, so a model is served on exactly one format, at that format's native path. The behaviour is recorded in `PRODUCT.md` §6.

## Code map

| Path | Purpose |
|---|---|
| `gateway/gateway.go` | `Gateway`, providers, options, limits (32 MiB request, 64 MiB response) |
| `gateway/inference.go` | `authenticate`, `admit`, `forward`, request log and metrics |
| `gateway/checks.go` | `prepare`: refused fields, hosted tools, the provider-fetch walker, `stream_options` |
| `gateway/body.go` | request body edits |
| `gateway/config.go` | `gateway.json` and the secrets it names |
| `gateway/meter.go` | usage extraction per format |
| `gateway/format.go` | served paths, error shapes per format |
| `gateway/catalog.go`, `gateway/prices.json` | model catalog and cost rates, generated from pi-ai |
| `gateway/store.go` | SQLite `gateway.db`: keys, requests, pricing overrides, hosted tools, egress policy |
| `gateway/control.go` | the control API and its two roles |
| `gateway/settings.go` | defaults: budget, reset period, RPM |
| `gateway/stub/` | shared dev upstream encoders for all three formats, text-only and scripted DeepSeek fixtures |

## Request path

`admit` authenticates the key, loads hosted-tool prices, reads the body under the cap, runs `prepare`, resolves the model in the catalog, and refuses unless the path matches the model's format, the key is entitled, the model has a price, the budget and hourly limit allow it, the RPM limiter allows it, and the provider key exists. `forward` then replaces the client's credentials with the provider key, forwards only `content-type`, `accept`, `anthropic-version` and `anthropic-beta`, streams the response, and lets the meter record usage. `record` writes the request log with `context.WithoutCancel`, so a client that hangs up still gets charged.

## Served formats

| Format | Path |
|---|---|
| `openai-completions` | `POST /v1/chat/completions` |
| `openai-responses` | `POST /v1/responses` |
| `anthropic-messages` | `POST /v1/messages` |
| model list | `GET /v1/models` |

## Metering

Usage always comes from the provider's own report: the final chunk on `/v1/chat/completions` (the gateway adds `stream_options.include_usage` when absent and drops the extra chunk from the client stream), `response.completed` on `/v1/responses`, and `message_start` plus `message_delta` on `/v1/messages`, including cache read and write tokens. Hosted-tool calls are metered from `server_tool_use` (Anthropic) and tool-call output items (OpenAI) at the admin-set price.

## Control API

`gateway-admin.token` grants full control; `egress-policy.token` can read `/control/egress` only. Endpoints cover egress policy, keys, the catalog, prices, hosted tools, defaults and the request log. A price override may set a model's cost and add a model for a keyless provider, but not move a provider that holds an operator key to another base URL: `PUT /control/prices/{model}` refuses a `baseUrl` the operator did not configure for that provider (`providerConfigured` and `operatorBaseURLs` in `gateway/gateway.go`), because the next request would carry the operator's key there. The same override carries the model's optional display `name` and one-line `description`, trimmed on the way in and bounded to `MaxModelNameRunes` and `MaxModelDescriptionRunes` (`gateway/catalog.go`): `/control/models` and the price list return them, and `GET /control/keys/{tenant}/models` writes `name` for every entitled model (`label()`, the display name or the id) and `description` when one is set, so an unset name is the id rather than a missing field. The portal proxies `/api/admin/gateway/*` with a path and method allowlist (`internal/host/portal/admin.go`) and passes the body through unchanged, and escapes a model ID containing `/` so it still arrives as the single `{model}` segment the control API matches; the egress proxy polls `/control/egress`.

## Traps

- `checkProviderFetches` walks the request as a JSON token stream and refuses any structured `url`, `image_url` or `file_url` holding a remote URL, plus any `file_id`. `allowRemoteMCP` exempts `url` inside `mcp_servers`. This is what implements P10's "the provider never fetches anything", and it also refuses legitimate provider features by design.
- Budgets are checked before the request; overshoot is limited to requests already in flight. A refusal carries `429`, the provider's own error shape and a `Retry-After` when the limit has a known end.
- The hourly limit's `Retry-After` is computed from the oldest charges inside the window, so it names the earliest moment the tenant drops under the limit.
- Request and response bodies are never stored.
- A model without a price cannot be entitled, and a hosted-tool type cannot be enabled without a price.
- A price override is checked when the catalog is built, not only when it is written: a row with a negative rate, an unordered tier or no cost is logged, naming the model, and skipped, so the built-in price applies (or the model is not served when it had none) instead of one bad row billing at a bad rate or failing every request.
- A price's tiers are checked on the way in: every rate is non-negative and each `inputTokensAbove` is above the one before it, so `Cost.USD` bills the tier the admin meant. `LoadPrices` and `PUT /control/prices/{model}` refuse a price that breaks either rule.
- A model's display name is the admin's, not a property of the catalog: it lives in the same override row as the price, so a model with no override, or one written before names existed, is named by its id in `models.json` and in the agent's `model` config option.
- `gateway/prices.json` must be regenerated (`loftdev gen prices`) when the pinned pi-ai version changes; `loftdev check` fails when the pin and the file disagree.
