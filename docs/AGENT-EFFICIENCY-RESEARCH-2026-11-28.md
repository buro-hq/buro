# Agent efficiency research

Baseline research at commit `05c29b7`, 28 November 2026. The [implementation checkpoint](AGENT-EFFICIENCY-IMPLEMENTATION-2026-11-28.md) records the subsequent fixes. Buro needs a common way to measure useful work and preserve context, with transport-specific cache and continuation handling. A DeepSeek-only cache fix would leave Ollama counters, Codex thread reuse, endpoint concurrency and the generic evaluation wrapper unresolved. Keep models, assignments and team composition editable; introduce no fixed role sequence or mandatory review gate.

The first implementation should repair measurement and continuation defects, then test a stable context projection with spare capacity. Choose improvements by independently verified task cost and time, rather than cache-hit percentage or decoding speed alone.

## Evidence and reproduction

The [sanitized measurement snapshot](assets/research/agent-efficiency-2026-11-28.json) contains source hashes, mock-protocol observations, historical timing totals and projection experiments. No real inference was dispatched for this research.

```sh
node tooling/research/agent-efficiency.mjs
node tooling/research/replay-context.mjs
```

The first command works without private archives: it uses production provider serializers with injected responses, a Node JSONL fixture in place of Codex, and an 80-exchange synthetic history. When available, it also reads ten saved Ollama evaluations and the final two Flash attempts. It blocks ambient fetch. Its output belongs to ignored `artifacts/agent-efficiency-research-2026-11-28/`.

The second command extracts the recorded runtime revision from local Git history and needs the existing private `artifacts/flash-validation-2026-11-26/` archive, including its SQLite continuation records. Optional positional arguments select the trace root and output directory. It reconstructs 801 logical requests. Every reconstruction matches the recorded message count and serialized character count. Original full wire bodies were not retained, so this is not a claim of independently proven byte-identical requests.

The installed Codex CLI was `0.172.0`. Its protocol was inspected without starting inference:

```sh
codex app-server generate-json-schema --experimental --out /private/tmp/buro-codex-schema-research
```

## Transport differences

| Connection                              | Reuse mechanism to investigate                                   | What Buro currently observes                                    | Research implication                                                                                          |
| --------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| DeepSeek HTTP                           | Provider-owned prefix cache; compatible private reasoning        | Input, output and cached input tokens                           | Stable-prefix experiments have historical billing evidence                                                    |
| OpenAI compatible HTTP                  | Actual endpoint and model determine caching                      | OpenAI and DeepSeek cache-read usage dialects                   | API compatibility does not establish cache policy, retention or write pricing                                 |
| Ollama                                  | Runner/model residency, prompt reuse and local resource pressure | Input/output counts and loading, input and generation durations | Preserve cache counters when supplied; benchmark time and memory, not an invented API bill                    |
| Native Codex                            | Controller process, native thread and model-side cache           | Thread-total input/output counts                                | Native internal model calls differ from Buro backend invocations; native context needs its own strategy       |
| vLLM behind OpenAI-compatible HTTP      | Server prefix caching and block reuse                            | Cached counts if the server returns the supported usage field   | Record server configuration and measure prefill separately                                                    |
| llama.cpp behind OpenAI-compatible HTTP | Prompt cache, slots and optional saved slot state                | Depends on endpoint response dialect                            | Record server version and slot behavior; avoid injecting native-server options into every compatible endpoint |

OpenAI caching depends on the rendered prefix, relevant settings and model policy. Current documentation also distinguishes cache reads, writes and ordinary input, with some controls specific to Responses. Buro currently implements Chat Completions, not a Responses adapter. Do not assume Responses-only controls work here or assign one price to every noncached input token. [OpenAI caching](https://developers.openai.com/api/docs/guides/prompt-caching).

DeepSeek automatically manages prefix reuse and reports hit/miss tokens. With tools, its documented reasoning continuation must be preserved according to the adapter contract. Neither missing usage nor a repeated text fragment proves a cache hit. [DeepSeek cache](https://api-docs.deepseek.com/guides/kv_cache/), [thinking and tools](https://api-docs.deepseek.com/guides/thinking_mode/).

Ollama documents `prompt_eval_cached_count` alongside prompt counts and phase timings. Model residency uses `keep_alive`; concurrency and context consume server memory. Availability and meaning must be checked against the deployed server version, especially for historical reports. [Ollama chat](https://docs.ollama.com/api/chat), [server configuration](https://docs.ollama.com/faq).

vLLM reuses matching leading blocks; a change invalidates dependent blocks after it. Per-request cache details require suitable server configuration. llama.cpp exposes its own prompt-cache and slot controls. These are server-specific capabilities, not universal OpenAI request parameters. [vLLM](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/), [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).

## Confirmed common defects and gaps

### Measurement can disable context calibration

`MeasuredBackend` in [evaluate-model.ts](../scripts/evaluate-model.ts) copies the backend ID and revision but omits `inputUsageScope`. The live session loop therefore stops recognizing prompt-scoped usage and leaves density at the initial estimate. A fixture instantiated the actual wrapper class: the wrapped backend advertised `prompt`, while the wrapper advertised nothing.

This affects evaluation through that wrapper for all portable HTTP transports. The separate Flash validation runner forwards the capability, so its calibrated results cannot be assumed to describe the generic CLI evaluator. Forward semantic capabilities through wrappers and verify that observing a backend does not change its request sequence or context selection.

### Cache counters disappear at two adapters

With 1,000 input tokens, 800 cached input tokens and 10 output tokens supplied by fixtures:

| Transport         | Cached input retained |
| ----------------- | --------------------- |
| OpenAI compatible | 800                   |
| DeepSeek          | 800                   |
| Ollama            | Absent                |
| Codex             | Absent                |

[OllamaProvider](../agent/providers/ollama.ts) ignores `prompt_eval_cached_count`. [CodexBackend](../modules/engines/codex-backend.ts) ignores `total.cachedInputTokens`. The locally generated native schema also exposes `cacheWriteInputTokens`; the current portable usage contract cannot represent it. Preserve reported quantities without inventing zeroes for older servers that omit them.

### Capacity is scoped to connections

Every transport factory creates a separate `RequestGate`. Two connections to the same Ollama endpoint and model, each with `capacity: 1`, produced two simultaneous fixture dispatches. This confirms connection-level admission, not an endpoint-wide limit.

An optional shared resource key should let connections share an endpoint limit when they compete for the same GPU or quota. Keep connection and endpoint limits distinguishable. Physical server congestion, eviction and performance impact still need live measurement; the mock establishes only admission behavior. [Transport factories](../modules/models/transports.ts).

### Continuation is unnecessarily invalidated or inaccessible

Creating a successor session strips adapter continuation and assigns new message IDs. Receipts remain owned by the old session, so copied receipt references cannot be opened by the successor. Separately, every model configuration save creates a new revision, even for a display-name or price edit, making otherwise compatible continuation fail the revision check.

Separate execution compatibility from display/pricing revisions. Carry private state only when the selected adapter explicitly accepts it, and transfer receipt access through explicit copied-history ownership. Model changes must retain portable history without attaching another model's private state. [Session creation](../modules/sessions/session-service.ts), [receipt ownership](../modules/sessions/receipts.ts), [configuration revisions](../modules/models/model-catalog.ts), [continuation selection](../modules/models/model-registry.ts).

### Usage is not a reliable monetary ledger yet

RunDetail prices all aggregate session tokens with the currently selected model's current configuration. Model switching and later price edits can change the apparent historical bill. Missing input/output prices can silently contribute zero. Retry attempts do not have a durable per-attempt cost record, and one native backend invocation may include several internal model generations.

Persist measured usage per logical request and transport attempt, with model identity, usage scope and applicable price revision. Distinguish reported cost, an estimate from configured rates, unknown billed work and account quota. Do not convert native subscription tokens or local GPU time into dollars without an explicit pricing basis. Keep successor-run totals linked so a budget stop does not reset the apparent task spend. [Current UI calculation](../src/features/runs/RunDetail.tsx), [HTTP retry boundary](../modules/engines/model-backend.ts).

## Context instability and avoidable work

### Historical HTTP reconstruction

The final Flash main session had 77 logical requests, 8.60 million input tokens, 11.09% reported cache hits and $2.35 cost at the archived rates. Its system content and tool definitions stayed unchanged. Of 76 adjacent request pairs, 71 changed before character 20,000; the median common prefix was 10,517 characters. The full message arrays were usually over 400,000 characters.

The [context builder](../modules/sessions/context.ts) reconstructs a fitting history view each request, sometimes replacing tool output with placeholders and sometimes selecting a different tail. Density calibration changes that selection further and resets at each `sessions.run`. The changing early history explains a concrete lost prefix-reuse opportunity; server cache persistence and eviction were not measured.

| Final main session projection | Serialized message bytes | Early prefix changes | New trimming operations |
| ----------------------------- | -----------------------: | -------------------: | ----------------------: |
| Existing projection           |               32,683,164 |                   71 | Recomputed each request |
| Stable view with 25% headroom |               28,462,880 |                    2 |                       3 |
| Stable view with 50% headroom |               24,054,855 |                    1 |                       2 |

The experiments reuse recorded answers and the baseline density estimates. They check that current assignments remain available and tool results retain their calls. They do not establish answer quality, actual token counts for the alternative prompts, realized cache hits or monetary savings. Historical early-prefix changes use a 20,000-character cutoff; the separate synthetic experiment uses 1,000. These are diagnostic thresholds, not provider cache boundaries.

### The effect also exists outside DeepSeek

On the same 80-exchange synthetic history, production serializers for OpenAI-compatible, DeepSeek and Ollama all produced 66 early-prefix changes under current projection, 17 with 25% headroom and 9 with 50% headroom. OpenAI-compatible message volume fell from 1,818,520 to 1,568,389 bytes with 25% headroom; Ollama fell from 1,782,252 to 1,542,543. These are serializer experiments with injected responses, not cloud or GPU speed measurements.

Keep a derived projection checkpoint and append new exchanges until the next deliberate compaction boundary. Preserve complete stored history as the authority. Validate spare capacity at several sizes; 25% and 50% are experimental choices, not universal defaults. Keep shared policy/reference material early and put changing assignments after it, while preserving instruction precedence.

### Repeated reads and tool confusion

The two final Flash attempts contain 1,043 completed tool actions and 382 `read_file` calls. Of those reads, 218 repeated the same recorded path/range parameters and identical full output, adding 765,023 bytes of repeated tool output before subsequent prompt reuse. These are observed repetitions, not proof that all independent rereading was unnecessary.

There were also 21 `command_read` calls with file-reading arguments such as `path` instead of `command`, plus two empty `command` calls. The previous conversational estimate incorrectly grouped all 23 as `command_read`. The returned generic string error gives little help recovering. Clarify shell/file tool descriptions and return a targeted hint. Compare error rates before choosing a rename; avoid silently interpreting malformed shell requests as different actions.

Share versioned observations and verification receipts by workspace content hash, relevant file hashes, command and environment/toolchain fingerprint. Reuse a successful check only when its dependencies remain valid. A filesystem read cache alone saves little API spend if every agent still receives the full text. Preserve independent review judgment while sharing reproducible facts.

## Local generation has a different bottleneck

Ten historical Ollama reports include completed, interrupted and ineffective runs. The following durations are sums over completed timed responses, not independently additive components of wall time; failed responses may have no timings.

| Historical case                | Requests | Whole-task seconds | Input evaluation seconds | Output generation seconds |
| ------------------------------ | -------: | -----------------: | -----------------------: | ------------------------: |
| Qwen 9B review, interrupted    |      261 |            1,893.8 |                    403.4 |                   1,426.7 |
| Qwen 35B review, completed     |       70 |              647.8 |                     88.9 |                     522.4 |
| Flint review, completed        |      156 |            1,152.0 |                    100.1 |                     920.8 |
| Flint ordinary task, completed |       40 |              777.2 |                    274.5 |                     462.7 |

For these review cases, eliminating all input evaluation would still leave substantial output generation. Fewer redundant steps, shorter useful responses, better handoffs and suitable model/team selection matter alongside prefix reuse. Current historical reports cannot supply an Ollama cache-hit percentage. The R1 cases that produced prose without tool effects are unsuccessful fixture outcomes, irrespective of apparent model completion. [Historical matrix and limits](RTX-THINKING-VALIDATION-2026-11-25.md).

Investigate model load/unload frequency, CPU offload, KV memory and queue time on the actual server before raising concurrency. Start with a single resident model and a shared endpoint limit; compare alternate schedules and residency policies separately. Record server/model/tokenizer versions, quantization, context, KV settings and serving flags.

## Native Codex needs a separate experiment

Two calls through the production Codex adapter and a local protocol fixture created two controller processes and two ephemeral threads, with no resume. Each call serializes portable non-system history as one text input. This avoids making hidden native state the authority, but gives up process/thread reuse and the original native structure across Buro turns.

This is per Buro backend invocation, not per internal Codex model request: dynamic tool calls can continue inside one invocation. The native CLI comparison in the old large-flow report is a different integration and does not measure this adapter's overhead.

First compare process reuse with separate threads. Then test same-session thread reuse and supported resume/fork/compaction separately, using a portable-history fallback and explicit reconciliation of tool effects after interruption. The app-server supports these thread operations; their economic and correctness benefit in Buro is still an experiment. [Codex app-server](https://developers.openai.com/codex/app-server).

If a native thread becomes persistent, subtract previous thread totals or use the correctly scoped delta. Adding cumulative totals after every turn would double-count. Native totals must never calibrate one prompt's size.

## Implementation order

| Priority | Concrete work                                                                                        | Acceptance evidence                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| P0       | Forward evaluation capabilities; retain Ollama/Codex cache counters; repair successor receipt access | Fixture regressions and observer transparency; no inference needed                                        |
| P0       | Per-request/attempt usage ledger, price snapshots and linked-run totals                              | Correct accounting for model switches, missing rates, retries and cumulative native usage                 |
| P1       | Stable projection, persisted compatible density and explicit compaction headroom                     | Prefix stability, bounded inputs and preserved assignments/tool exchanges, then held-out task correctness |
| P1       | Targeted tool-error feedback and versioned shared observations/check receipts                        | Reduced repeated failures/reads without stale results                                                     |
| P1       | Optional shared endpoint admission and residency-aware scheduling                                    | Measured queue, memory, load and task-time changes on the deployed server                                 |
| P2       | Codex process reuse, then opt-in native thread continuity                                            | Portable recovery, no duplicated effects and independently measured turn/task cost                        |
| P2       | Endpoint-specific cache controls or a separate Responses adapter where justified                     | Confirmed protocol/version support and billing benefit for the selected model                             |

The data needed for observation is small: backend/model/compatibility IDs, usage scope, attempt IDs, hashes of policy/tools/schema, projected message IDs or stable hashes, byte counts, changed-prefix position, density, trimming reason, cache read/write quantities when reported, request/queue/first-output/phase timings and code-state identity. Full prompts and private reasoning need not become public diagnostics. Keep unknown quantities explicit.

For cache-write billing, require adapter-declared disjoint buckets before computing ordinary input as total minus cache reads and writes. Different write lifetimes may have different configured rates. A missing bucket or rate makes the monetary estimate partial; it must not become zero. This extends the current pricing model only for endpoints that actually report and bill those quantities.

## Controlled experiments

Run offline reconstruction and fixture checks first. A live batch should use an explicit spend allowance and one changed factor at a time. Record physical attempts where observable; label native internal counts unavailable when only turn totals are returned.

1. Compare current projection with stable views at 0%, 25% and 50% headroom. Separate cold, warm and post-interruption cases.
2. Compare executor alone, executor with one focused collaborator, and coordinator with executor. Use the same source snapshot, task and independent checks; keep model and tools fixed within each comparison.
3. Compare text-only handoff with facts/paths/version references and a compact validated checkpoint. Measure rediscovery and requirement loss.
4. Compare repeated full review with scoped review and reusable verification facts. Count confirmed findings, false positives, escaped defects, correction time and full cost.
5. On local servers, compare residency and endpoint admission independently of context policy. On native Codex, compare process and thread reuse independently.

Use short, medium and long tasks, including cross-file implementation, debugging and review/repair. Three repeated trials per selected cell can expose variability; do not launch the full Cartesian product. Stop inferior configurations early using a predeclared quality/budget rule. Independent checks must stay outside the model's completion claim.

Report successful-task cost and time, failure rate, input/output/cache-write/cache-read volume, repeated reads and ineffective actions, review precision and observed memory/queue effects. Cache-hit ratio is explanatory, not the optimization target. No speedup or savings multiplier is established for a transport until this controlled validation completes.
