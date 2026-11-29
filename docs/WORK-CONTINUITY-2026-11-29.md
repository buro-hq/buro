# Shared budgets and team continuity, 29 November 2026

This implements the next priorities from the [efficiency follow-up](AGENT-EFFICIENCY-FOLLOWUP-2026-11-28.md): shared admission limits, continuity across context reduction, and evidence-based recurrence feedback. Collaborators remain ordinary sessions with editable assignments. No fixed role pipeline, automatic model routing or mandatory delegation was introduced.

## Shared run budget

Run and preset launch options accept:

```json
{
  "budget": {
    "maxRequests": 60,
    "maxCostUsd": 0.5
  }
}
```

Limits are optional and absolute for the shared work, including collaborators, HTTP retries, automatic reviewers and linked successor attempts. Successors retain a budget root; sibling continuations draw from the same recorded pool. A new independent run has a separate pool. An explicitly raised successor limit applies to the accumulated shared work, not just new calls.

The usage service serializes admission and settlement. Before any generation, it persists a price snapshot and a reservation based on the most expensive configured input bucket, a conservative input bound and the output allowance. Every HTTP retry needs a new admission. Complete reported usage releases the unused part of the reservation. Interrupted, missing or partial usage retains its reservation. A known not-dispatched failure consumes neither cost allocation nor request allowance. An admission denied by the budget is recorded as not dispatched, with `WORK_BUDGET_EXHAUSTED`, rather than as a provider outage.

Reservations survive process restart in the existing usage store. Earlier usage without a reliable price/reservation prevents dollar admission; legacy sessions lacking attempt accounting also prevent pretending that their request count is known. Token prices are user configuration, and dollar limits bound the configured cost estimate rather than guaranteeing an invoice amount. An active reservation can prevent another concurrent admission even when actual eventual spend would be smaller.

`maxRequests` counts admitted backend attempts. For portable HTTP backends, each generation retry is a separate attempt. For native backends it counts host turns, not hidden internal generations. Native turns currently expose no bounded generation/output envelope, so a dollar budget rejects them before native execution. Request-only native limits remain available with that turn-level meaning. The host does not invent a zero cost or promise a native per-generation limit it cannot enforce.

Limits can be set in the launch form and saved in presets. The run view shows shared admitted attempts, allocated cost and funds held for active/unknown usage. Before continuing saved work, the user can edit the next attempt's absolute limits, including adding a budget to previously unlimited work. An explicit empty budget disables limits for that continuation; omission inherits the previous options. Existing runs are not silently assigned a new cap.

Automatic review now propagates budget exhaustion into the run's failed status. It preserves the implementation and review history, records the reason and stops starting further reviewers. A completed implementation alone does not make an interrupted review cycle appear successful.

## Continuity across compaction

The request projection derives a bounded progress observation from saved exchanges: recent changed paths, command/check outcomes, verification references, collaborator IDs/statuses and literal report excerpts. Historical failures are identified as historical, not inferred to be unresolved. Reports can retain both a short beginning and ending so limitations at the end are not always lost.

The checkpoint stores a source message boundary and a byte allowance, not another authoritative transcript. Restart reconstructs the same observation from the saved prefix. It changes only at deliberate compaction, preserving append-only growth between compactions. The task and latest observed exchange still take priority. Progress output is sized against the actual input allowance; the selector can fall back to the smaller omission note if necessary. Full messages, receipts and private continuation remain with their original owners.

`session_status({})` lets a coordinator recover existing conversation IDs, statuses and concise results for its current work. With a session ID it retains the previous detailed behavior. Standalone callers only see themselves and their own direct collaborators. This provides recovery when an older handoff ID no longer fits the request view.

## Repeated observations

Saved tool messages now carry host metadata: effect, argument/output hashes, observed exit/error status and a captured code tree where available. This metadata stays out of provider messages. Workspace snapshots are shared until a host write/command invalidates them. Before issuing a recurrence advisory, the host refreshes the snapshot to check for external tracked/untracked code changes. Concurrent writers make an in-flight read's state uncertain rather than falsely unchanged.

The detector examines the current conversation since its most recent actual user assignment. New evidence or a changed captured tree resets recurrence. An independent reviewer has its own conversation and does not inherit another agent's repetition count. Three matching observations without new information produce feedback to reconsider missing evidence and the next approach. Actions still execute; the detector neither caches arbitrary commands nor blocks independent judgment. Ignored inputs and external state are explicitly outside this code-tree observation. Non-Git or otherwise unverifiable state produces no unchanged-state advisory.

## Validation protocol

Local coverage includes concurrent reservation races, persisted unknown usage after restart, immutable historical prices, sibling continuations, HTTP retry admission, coordinator plus two collaborators, automatic review exhaustion, multiple progress facts after compaction/reload, recovery of collaborator IDs, independent review isolation, changed files, new evidence and snapshot invalidation. A monetary admission test stops inference before the first dispatch, raises the successor allowance and verifies that saved work survives. The browser scenario saves a budget in a preset, launches with it, raises the limit for a saved-work continuation and checks the accumulated shared count. The application suite has 175 passing tests; all three browser scenarios, formatting, lint, types and the production build passed.

The live matrix repeats the same two coding contracts, short/seeded long history, solo/team modes and two repeats: 16 matched planned cases. Two additional long-history probes use two collaborators with explicit disjoint file ownership. These probes are reported separately from the one-helper groups. Every case has an application budget of 24 admitted attempts and USD 0.02 at configured Sunday prices. A separate experiment guard caps all 18 cases together at USD 0.50 using upper peak prices and at most 432 HTTP dispatches. No paid run is part of CI.

The [dated rates](assets/research/agent-efficiency-rates-2026-11-29.json) were checked against the [official pricing page](https://api-docs.deepseek.com/quick_start/pricing/). Expected values remain outside agent workspaces, inputs are frozen and only allowed source files may change. Acceptance requires both independent file checks and completion of the flow. Agent-written tests and a correct partial result alone do not count as completion.

The matrix uses the only saved provider connection, DeepSeek Flash. Common behavior is also exercised with local fixtures; this is not a cross-provider quality claim. Seeded archived records are not a naturally accumulated production task. Order is counterbalanced, but cache warmth and model randomness remain uncontrolled. Source snapshots and manifest hashes identify the actual measured runtime.

## Live results

The [18-case result snapshot](assets/research/work-continuity-matrix-2026-11-29.json) contains all planned cases: 319 physical HTTP dispatches, reported usage for every dispatch, USD 0.100096 in Sunday usage estimates and USD 0.200193 at upper peak rates. All 18 file results passed their independent checks and changed only permitted files. Eleven flows completed; seven stopped at the application's shared 24-attempt allowance. None failed because of the experiment-wide dollar guard or a provider outage. Every stopped case has complete cost accounting with no held or unknown allocation left over.

| Contract  | History | Helpers | Completed and passed | Median physical requests, all attempts | Median known USD, all attempts |
| --------- | ------- | ------: | -------------------: | -------------------------------------: | -----------------------------: |
| Queue     | Short   |       0 |                  2/2 |                                      6 |                       0.001527 |
| Queue     | Short   |       1 |                  2/2 |                                   18.5 |                       0.007219 |
| Inventory | Short   |       0 |                  2/2 |                                      8 |                       0.002241 |
| Inventory | Short   |       1 |                  2/2 |                                     19 |                       0.006608 |
| Queue     | Long    |       0 |                  2/2 |                                     15 |                       0.004134 |
| Queue     | Long    |       1 |                  0/2 |                                     24 |                       0.008413 |
| Inventory | Long    |       0 |                  1/2 |                                     21 |                       0.006255 |
| Inventory | Long    |       1 |                  0/2 |                                     24 |                       0.006449 |
| Queue     | Long    |       2 |                  0/1 |                                     24 |                       0.007270 |
| Inventory | Long    |       2 |                  0/1 |                                     24 |                       0.007133 |

The original 16-case comparison still completes 11/16 flows, the same count as the previous checkpoint. Its known estimate is USD 0.085693, compared with USD 0.077586 previously. This does not demonstrate a saving or a quality improvement. The two extra probes are not pooled into that comparison.

The [team diagnostics](assets/research/work-continuity-team-diagnostics-2026-11-29.json) confirm the requested team shape in all 18 cases. Both two-helper probes started exactly two direct collaborators, without nested helpers. Their observed file-tool writes had disjoint paths. In each probe, one helper completed and the other helper plus coordinator reached the shared budget. Shell edits are not assigned to paths by this post-processor, so file-tool evidence is not a complete write audit.

No recurrence advisory was observed in these live cases. New or varied commands, outputs and captured trees prevented exact recurrence matches. The detector works in the controlled cases, but its current strict conditions did not catch this experiment's waste. The matrix also recorded 29 fresh verification calls and no actual verification reuse. Neither feature should be presented as a demonstrated live cost reduction here.

## Additional 32k team probes

Two bounded probes use the same long-history contracts with a 32,768-token connection context, a USD 0.04 application allowance and the same 24-attempt cap. Tool help additionally points to the sandbox's `$TMPDIR` after an observed `/tmp` permission failure. The context and guidance therefore change together; this is a configuration probe, not an isolated context-size experiment. Both coordinator and helpers use the 32k connection.

The [32k snapshot](assets/research/work-continuity-team-32k-2026-11-29.json) reports:

| Contract  | Completed and passed | Requests | Estimated USD |
| --------- | -------------------: | -------: | ------------: |
| Queue     |                  1/1 |       18 |      0.017949 |
| Inventory |                  0/1 |       24 |      0.007651 |

Both file results passed independently. The inventory coordinator reached the application attempt limit. Its [diagnostics](assets/research/work-continuity-team-32k-diagnostics-2026-11-29.json) also show one direct helper starting an additional nested helper, despite the requested single implementation handoff. That case does not conform to the one-helper shape and is not evidence of a controlled one-helper performance comparison. A larger context helped one case finish, but did not establish reliable collaboration.

Across all 20 new cases: 361 physical requests, 20 independently correct file results, 12 completed flows, USD 0.125696 in usage estimates and USD 0.251393 at upper peak rates. Both experiments remained below the stated combined USD 0.50 allowance. These are estimates, not invoices. Source hashes were verified at the end of both measured phases.

After the measured phases, verification shell execution was tightened to `bash -e -o pipefail`: a failed check followed by a successful `echo` cannot produce a cached success. A real sandbox integration test executes that pattern twice and verifies both attempts fail and no success receipt exists. This final behavior is covered locally, not by another paid matrix.

## Remaining limitations

This checkpoint provides bounded admission, honest accounting, preserved observations and recovery controls. Long-history team completion and cost have not improved in this dataset. Remaining waste includes varied ad-hoc checks, bad test expectations, repeated inspection and instruction-only control over nested delegation. Tool access restrictions already allow callers to constrain collaboration capabilities explicitly when required; the runtime does not silently turn a natural-language assignment into a fixed role graph.

The next controlled team study should separate context size, helper tool access and verification strategy, with repeated genuine repository tasks. Exact recurrence alone is too narrow for varied unsuccessful approaches, while broader automatic blocking could suppress valid independent review. Native per-generation dollar admission still requires a bounded native protocol. No broader model/provider ranking follows from the available connection and small fixtures.

## Checkpoint review

Connection admission now survives backend replacement, so editing metadata or configuration while an old request is active cannot create a second independent concurrency allowance. Validated backends activate their admission settings on registration; catalogue drafts and failed endpoint construction cannot change live connection or resource capacities. Existing requests retain their original resource group.

Native conversations reject concurrent turns before controller acquisition, including the idle-controller reuse path. Shutdown tracks every owned connection, including active processes with process reuse disabled and catalogue processes, and rejects queued work before another process can start. Four regression scenarios cover these races and lifecycle boundaries. The application suite now has 179 passing tests.

## Explicit work checkpoints

`work_update` saves a bounded checkpoint owned by the calling session: a summary, open questions, evidence references and an optional proposed check with its reason. Updates replace only that session's note and require the current revision; a conflict returns the saved state. Collaborators cannot silently overwrite each other's checkpoint. Read-only reviewers can save conversation notes without changing workspace files.

`work_read` recovers the caller's note and pages through related notes. Run participants and linked successor attempts share the existing work lineage; unrelated runs and standalone session families remain isolated. Notes survive restart independently of transcript compaction. Compaction can retain a bounded literal checkpoint preview; the complete record remains available through the tool. No checkpoint declares a task complete, verifies a claim, executes a proposed command or requires a fixed sequence of roles.

The run's Work checkpoints tab and `work-state.read` API expose these notes and refresh when collaborators update them. Four integration scenarios cover ownership, restart, linked attempts, revision conflicts, input bounds, pagination, API composition and compaction reload. The browser workflow verifies that a collaborator's note appears without reloading the run. The full application suite has 183 passing tests and all three browser scenarios pass.

## Further review and budget visibility

`work_read` also returns the calling run's current shared budget allocation, including collaborators and linked attempts. Request limits count admitted host attempts; cost allocation includes active and unknown reservations. This is an observation at read time, not a promise that another participant cannot consume the allowance. Agents can request another snapshot while planning additional investigation. Budget data is returned on demand without rewriting the shared system prefix. The ordinary shell tool now explains that verification should use `verification_run` to detect earlier statement and pipeline failures.

Metadata-only model edits retain the existing backend object when the transport opts in with `reuseOnMetadataEdit`, as all built-in transports do. Renaming a connection or changing its prices therefore does not discard reusable native processes and threads. Extension factories keep receiving every edit unless they opt in. Changes to transport settings still construct a replacement. Removing one model alias retires its backend only after the last alias releases it. The registry no longer retains replaced backends that have no shutdown resource.

Native shutdown rechecks ownership after waiting for idle-controller eviction, preventing a replacement process from appearing after shutdown captured its connection list. Closed and busy pre-dispatch requests are reported as not dispatched. The shutdown regression also requires pending work to settle before its own request timeout, rather than accepting eventual timeout as proof of termination.

These later changes are separate from the repository comparison's frozen `cafb29c` runtime. No live improvement is attributed to them without another controlled comparison.

The [repository comparison](REPOSITORY-EFFICIENCY-2026-11-29.md) reports the subsequent controlled repair tasks, including unsuccessful flows and conservative unknown-cost holds. A further accounting fix preserves reported terminal usage when proposal validation fails, without turning an unsealed stream into a final billing observation. This covers shared HTTP/OpenAI/DeepSeek and Ollama adapters; missing counters remain unknown.
