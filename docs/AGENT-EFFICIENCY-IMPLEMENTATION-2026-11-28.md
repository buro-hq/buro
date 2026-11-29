# Agent efficiency implementation, 28 November 2026

The [baseline research](AGENT-EFFICIENCY-RESEARCH-2026-11-28.md) identified unstable context selection, lost continuation and usage information, repeated checks and independent connection limits. This checkpoint implements the common fixes across transports. Provider-specific behavior remains in adapters; roles and team composition remain editable.

The [follow-up](AGENT-EFFICIENCY-FOLLOWUP-2026-11-28.md) records subsequent fixes for task duplication, verification references and loss of the latest action during compaction, together with repeated stress measurements. The small original comparison below remains a historical checkpoint.

## Implemented behavior

- Context selection now keeps a stable request view and appends new exchanges until it fills. Compaction reserves 25% spare capacity by default, configurable with `contextHeadroom`. The projection stores message identities and density calibration; complete portable history remains saved. Calibration and projections survive restart. Per-attempt context measurements include size, density and prefix/tool/schema hashes without storing another raw prompt.
- Copied sessions retain authorized receipt access and compatible private continuation. Receipt access does not extend to unrelated sessions. Metadata and price edits preserve the backend compatibility revision. Execution configuration or credential changes invalidate compatibility.
- Every HTTP transport attempt, including retries, has an independent persisted usage record with a frozen model and price snapshot. Linked runs can be summed through `usage.summary`. Ollama cached-input counters and native cached/cache-write counters are preserved. The evaluation wrapper forwards prompt calibration scope. Missing usage or prices remain partial rather than appearing free.
- Connection limits can share an explicit `resourceGroup`, preventing aliases for one GPU or endpoint from independently consuming their full limits. Connection admission still applies. See [model settings](MODELS.md) for capacity semantics.
- Codex connections reuse owned controller processes by default. Thread reuse is opt-in and requires compatible system/tools/schema and an unchanged portable history prefix; other requests start a fresh thread. Cumulative usage is converted into invocation deltas. Abort, process failure, backend replacement and application shutdown release owned processes. Portable history remains sufficient for recovery.
- `session_start` and `session_send` accept observed `facts` and relevant `paths`. Large native tool results use the same compact receipt-backed messages as portable sessions. `command_read` explains that it expects a shell command and points path-only requests to `read_file`.
- `verification_list` and `verification_run` share successful local checks across collaborators. Reuse is explicit. The key includes workspace identity, captured Git tree, command, runtime and dependency receipts. Changes, failures, interrupted/truncated results and commands that modify the captured tree prevent reuse. Network access is disabled. Ordinary commands are never cached.
- Model settings expose cache-write pricing, shared resources, context reserve and native reuse. Run cost displays linked attempt accounting. Launch instructions describe their main-session scope; shared work policy is labeled separately. CI now runs the application suite and a separate browser suite.

Verification fingerprints cover the declared code/runtime/dependency inputs. Checks depending on other ignored files, external tools, services or environment variables must run fresh. Shared verification is evidence an agent can inspect, not a mandatory replacement for independent judgment.

## Validation

The integration suite covers copied receipts/private continuation, compatibility revisions, retry pricing, linked costs, unknown prices, restart calibration, stable tool correlation, Ollama cache usage, shared admission, native reuse and verification invalidation. All 157 application tests and three browser scenarios passed; lint, formatting, type checks and the production build passed. The suites also exercise normal runs, review, cancellation and model editing. Historical replay still matches all 801 recorded requests by message count and serialized character count; original full wire bytes were not retained. Remote CI has not been run for these uncommitted changes.

One bounded live comparison used the saved official DeepSeek Flash connection on an isolated fixture, with retries disabled. Both solo cases passed eight independent checks and changed only the two allowed files. The [sanitized results](assets/research/agent-efficiency-live-2026-11-28.json) retain reported usage and the runtime manifest hash.

| Case                      | Physical requests | Wall time | Estimated USD, off-peak | Outcome                                                   |
| ------------------------- | ----------------: | --------: | ----------------------: | --------------------------------------------------------- |
| Baseline solo, `05c29b7`  |                 7 |   15.00 s |                0.001852 | Completed, 8/8 checks                                     |
| Updated solo              |                 5 |   10.62 s |                0.001352 | Completed, 8/8 checks                                     |
| Updated with collaborator |                12 |   35.32 s |                0.005312 | Files passed 8/8; flow stopped at local request allowance |

All 24 dispatched calls returned usage. Their total estimate is USD 0.008516 using the documented Saturday off-peak rates. The conservative allowance was USD 0.50, with USD 0.419716 reserved at peak rates before dispatch. These are usage-based estimates, not an invoice. The locally blocked next request was never sent; its generic transport error is not evidence of a provider outage. Its ledger record correctly remains unknown and the team total partial.

This was one sequential trial per case. Cache warmth and model randomness were not isolated, and the short fixture did not exercise long-context compaction. It does not establish a general speedup or an optimal team size. Other adapters were checked locally with protocol fixtures, not paid provider runs. Later lifecycle/UI fixes were covered locally after this live runtime checkpoint.

## Reproduction and next measurements

`tooling/research/agent-efficiency.mjs` runs local serializer/protocol probes. `replay-context.mjs` reads private historical traces against their recorded Git runtime. The published baseline snapshot remains historical and is not overwritten with post-fix measurements.

`validate-efficiency.mjs --live` is an explicitly paid, bounded experiment using an existing official connection and isolated fixture state under ignored `artifacts/`. It rejects invocation without `--live`; no paid run is part of CI. The existing dated output directory also prevents silently replacing an earlier fixture run.

The next useful dataset is repeated matched tasks spanning short/long history and solo/team modes on each configured provider. Track completion, independent checks, total linked cost, retries, unknown usage, prefix stability and latency. Compare context reserve values only when long-history tasks actually trigger compaction. Native thread reuse remains opt-in until real multi-turn recovery and tool-heavy workloads have broader coverage. No automatic model routing or fixed role pipeline was introduced.
