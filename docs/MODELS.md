# Model connections

Add connections in **Models**, or call `models.save` through the CLI/API. Connections are application-wide. A run can override the default model, and a session can select another model for its next request without losing shared history.

```json
{
  "configuration": {
    "name": "Local thinking model",
    "transport": "openai-compatible",
    "endpoint": "http://192.168.1.50:18081/v1",
    "model": "YOUR_MODEL_ID",
    "local": true,
    "thinking": true,
    "contextTokens": 32768,
    "outputTokens": 8192
  },
  "apiKey": "YOUR_PRIVATE_KEY",
  "default": true
}
```

Keep a real key in a private file and pass its path with `npm run cli -- models.save @connection.json`. It is not returned by `models.list`. Omit `apiKey` when updating a saved connection to retain its key; send `null` to remove it.

| Transport           | Endpoint and behavior                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `openai-compatible` | OpenAI style `/models` and `/chat/completions`; local endpoints receive chat template thinking settings      |
| `ollama`            | Native Ollama API and its `think` setting                                                                    |
| `deepseek`          | Chat completions with the explicit `thinking` field, enabled by default                                      |
| `codex`             | Installed native app-server, existing login or a configured key, portable Buro history and common host tools |

`models.discover` queries available IDs from a draft or saved connection without saving a placeholder or starting inference. A missing catalogue does not prevent entering an ID directly. Selecting a model does not trigger a readiness or coding test.

Thinking controls depend on the endpoint and model. `reasoningEffort` and `reasoningBudgetTokens` are explicit provider settings; a generic OpenAI style endpoint has no universal thinking switch. Local chat template flags, Ollama `think` and DeepSeek `thinking` use their own protocols. Check the requested model's actual behavior when comparing quality.

`capacity` controls concurrent requests to a connection. Defaults are conservative for a local model and allow parallel cloud/native requests. Context and output allowances are explicit; context must leave room for the requested output. Saved history is retained when its request view is reduced to fit context.

`ModelTransport` implementations register through application composition and appear in the interface through `models.transports`. A transport can expose `optionsSchema`, validate and normalize `configuration.options` with `normalize`, and supply `defaultCapacity`. Unknown API root fields are rejected; credentials stay separate. The editor renders declared boolean settings and offers JSON input for other option shapes. Backends, sessions and tools do not route by role name, parameter count or a particular model family.

`retries` controls safe HTTP generation retries for interrupted streams or temporary endpoint failures; the default is two retries with short backoff. Set it to `0` to disable them. Authentication, billing and invalid requests are not retried. Tool effects run only after a complete validated response, and native backend tool execution is not replayed by this HTTP adapter. Pending retries stop immediately when the session is cancelled.

`pricing` holds optional user-supplied USD prices per one million tokens: `inputPerMillion`, `cachedInputPerMillion`, `cacheWriteInputPerMillion` and `outputPerMillion`. Each transport attempt saves its own model and price snapshot. The run view includes linked predecessors; changing a model or its current prices does not reprice historical attempts. Missing rates or usage make an estimate partial. A missing cache-read rate falls back to the ordinary input rate. Cache-write tokens are a separate disjoint bucket when reported; missing write prices remain unknown.

`usage.list({runId})` returns attempt records and `usage.summary({runId, includePrevious:true})` returns linked-run totals. Failed or interrupted attempts without usage remain unknown. Native turn totals are not prompt-size measurements. Historical sessions without attempt snapshots contribute reported tokens, but their historical prices are not invented.

Reported terminal usage is retained even when later tool-argument validation fails. It belongs to that failed transport attempt; a retry starts its own accounting. A usage observation does not make the proposal valid or authorize a tool. Missing terminal markers or missing counters do not release unknown allocation.

Launch options and presets accept `budget: {maxRequests, maxCostUsd}`. Admission and reservations are shared across the coordinator, collaborators, HTTP retries, reviewers and linked continuations. Unknown spend keeps its reservation; current connection prices never release or reprice older attempts. The run view exposes held allocation and lets the user edit absolute limits before continuing saved work. Dollar admission requires a bounded single-request backend and configured input/output rates. Native request-only limits count host turns; native dollar limits are rejected before execution because internal generations are unbounded at this boundary. See [shared budget semantics](WORK-CONTINUITY-2026-11-29.md).

`resourceGroup` optionally shares request admission across connections, including different models on the same GPU. `resourceCapacity` sets that group's limit (initial default 1); an explicitly saved capacity updates the live group. Connection-level `capacity` still applies independently. Admission belongs to the host and covers built-in and extension transports alike; transport factories themselves only construct protocol adapters. Use a consistent group capacity in saved member configurations. Groups are explicit configuration, not inferred from role or model names.

`contextHeadroom` selects spare capacity after a full portable context is shortened (0–0.75, default 0.25). This is a soft target: the latest observed action and result take priority. The selected view is then extended until it fills again. Complete history remains saved, including full exchanges represented by bounded observations in a small request view. Density calibration persists by session/model/compatible backend revision, including application restart and copied work.

Codex connections reuse owned controller processes by default (`options.processReuse:true`). `options.threadReuse` is off by default; enable it to continue a compatible in-memory thread. Changed tools, schema, system content or portable history start a new thread. Model/configuration replacement and process failure retain portable recovery. No hidden native checkpoint becomes application state. Cached and cache-write usage counters are retained; cumulative thread usage is converted to per-invocation deltas.

See the [architecture boundary corrections](ARCHITECTURE-BOUNDARIES-2026-11-29.md) for normalization, ownership, cancellation and incremental accounting guarantees.

Native Codex built-in filesystem, shell and network permissions are deliberately restricted; advertised Buro dynamic tools execute through the host under their own enforced scope. A native sandbox description alone does not establish that those tools are unavailable. The [product validation](PRODUCT-VALIDATION-2026-11-30.md) records an initial refusal without tool use and a separate accepted followup after clarifying that boundary.
