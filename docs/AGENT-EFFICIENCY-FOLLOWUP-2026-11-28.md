# Agent efficiency follow-up, 28 November 2026

This follows the [implementation checkpoint](AGENT-EFFICIENCY-IMPLEMENTATION-2026-11-28.md). The work examines actual coordination overhead, exercises compaction and compares independently verified solo/team work. The implementation remains transport-independent. Only the saved DeepSeek Flash connection was available for real provider runs.

## What the original team trace establishes

The original short team run did not deadlock. Its main session made six successful model calls, and the implementer made six. The implementer completed; the main session inspected both resulting files and ran a passing public check. The next model call, needed to produce the main session's final response, was blocked by the experiment's physical-request limit. The final flow failed even though all eight independent file checks passed.

The [sanitized trace analysis](assets/research/agent-efficiency-team-analysis-2026-11-28.json) records:

- A 3,465-byte handoff, including 2,854 bytes of assignment text, source listings, suggested implementations, facts and paths. Shared task background was already available to the implementer.
- A 2,294-byte implementer report that copied full source files back to the main session.
- Seven identical read/list results repeated across sessions, totaling 2,469 output bytes. Some reads are justified by safe editing and independent review; these counts are not seven proven avoidable actions.
- One failed additional check caused by an incorrect generated expectation. The source implementation was already correct. The implementer corrected the expectation and reran the check.
- A baseline command whose final `node --version` hid an earlier check failure in the shell exit status. The failure remained visible in stderr; this was not a false success from `verification_run`.

This trace supports concise evidence transfer and careful test expectations. It does not support disabling independent review or automatically considering files correct before verification.

## Additional fixes

Main run tasks are sent once as their visible user assignment. The same context remains in session metadata for collaborators, whose own assignments differ. This avoids sending the full task in both the system and user messages while keeping the conversation readable.

The collaboration tool and default work policy ask for concise assignments, changed paths, check references and unresolved issues. These defaults remain editable; existing custom policy is not overwritten. Fresh source inspection remains appropriate when needed for an edit or review.

`verification_list` now returns bounded command previews and full verification IDs. `verification_run({verificationId, reuse:true})` uses a current result without copying a long command. If that receipt is stale, it runs the saved command against current files. Unknown receipts and receipts from another workspace are rejected. The original command remains available in its persisted record. Reuse still requires explicit consent in the tool arguments and appropriate captured inputs.

## Compaction regression found by the matrix

The first matrix deliberately used an 8,192-token context and 2,048-token output allowance. At that size, long generated check arguments plus their results can fill the portable request view. The previous selector could stop selecting history when that latest exchange did not fit the reduced target, discarding the very action whose result the next response needed. In one saved request, only system content, two task messages and the generic omission note remained. The model then repeatedly inspected files and reran checks on already-correct code.

The fix makes the context reserve a soft target. The latest observed exchange takes priority. Compact tool output retains reported exit status, verification/receipt references and bounded literal output. If an exchange's full call arguments cannot fit even the hard budget, a derived observation summarizes that completed exchange instead of silently discarding it. This summary contains saved message identities and observed results; it never authorizes replaying the action. Full calls, private adapter state and output remain in their original storage. Checkpoint reload reconstructs the same observation. Synthetic notes are excluded when selecting user task anchors.

The [offline audit](assets/research/agent-efficiency-context-progress-audit-2026-11-28.json) replays 201 saved request views, including locally blocked final attempts. Both selectors receive identical saved prefixes, private continuation and recorded density. Among 182 requests following tools, the old selector lost the latest exchange three times; the fixed selector lost it zero times, with no projection errors. This checks retention, not model quality or new cache hits. Regression tests additionally cover an exchange too large for the full request, retained receipt/exit status and reconstruction after restart.

The same [audit on second-phase histories](assets/research/agent-efficiency-context-progress-after-audit-2026-11-28.json) covers 256 request views, including 232 after tools. The old selector loses the latest exchange six times; the fixed selector loses it zero times, with one latest exchange represented as an abbreviated observation and no projection errors. Long-history failures therefore persist even when this specific retention defect is absent.

## Experiment protocol

`node tooling/research/matrix-efficiency.mjs` prints a plan without opening saved connections or making requests. `--live` requires an explicit connection and a dated rate sheet. The matrix has two coding contracts, short and seeded long history, solo/team modes and two repeats: 16 planned cases, with counterbalanced ordering. The long history consists of 64 unrelated completed records, not hidden answers or a naturally accumulated production workload. Both modes receive the same seeded main history. Collaborators start with shared task context and their own assignments.

Each case uses fresh isolated Git source and application state. The queue contract has eight independent cases; the inventory quote pipeline has ten. Expected values stay outside the agent workspace. Inputs are deeply frozen. Acceptance requires passing those independent checks, touching only allowed source files and completing the run. Agent-written tests are additional evidence rather than the acceptance oracle.

Retries are disabled. Each case has a 24-HTTP-request and 180-second limit. A shared research allowance reserves input/output cost before dispatch using explicit upper rates. Reported complete usage releases only unused reservation; missing usage retains it. All HTTP calls pass through that guard. This mechanism does not cover native-provider dispatch or create an application-wide spending limit.

The first phase stopped at 192 physical requests after attempting 11 of 16 planned cases. All 11 file results passed their independent checks, but only four flows completed. Reported Saturday estimates totaled USD 0.049263; upper-rate accounting totaled USD 0.098527. Its [results](assets/research/agent-efficiency-matrix-before-context-fix-2026-11-28.json) preserve failures and unattempted groups rather than treating them as completed trials.

A second phase repeats the matrix after the context fix, with an upper-rate allowance of USD 0.40. Combined with the first phase's USD 0.098527, this stays within the initially stated USD 0.50 allowance. The second phase also retains an owned source snapshot and manifest for the measured runtime. Its changes include relocating the duplicate main task to the visible user message, so this live comparison does not isolate a single code change; the offline audit isolates selector retention.

The [second phase results](assets/research/agent-efficiency-matrix-after-context-fix-2026-11-28.json) contain all 16 planned trials and 250 dispatched requests. All 16 file results passed independently; 11 flows completed, and five reached their 24-request case limit. The upper-rate total was USD 0.155173, with no dispatched requests missing usage. The Saturday usage estimate was USD 0.077586. Both new phases together used 442 physical requests with USD 0.253700 upper-rate accounting and a USD 0.126850 Saturday estimate. These totals exclude the earlier three-case checkpoint and are not invoices.

| Task      | History | Mode | Completed and passed | Median requests, all attempts | Median known USD, all attempts |
| --------- | ------- | ---- | -------------------: | ----------------------------: | -----------------------------: |
| Queue     | Short   | Solo |                  2/2 |                           7.5 |                       0.002170 |
| Queue     | Short   | Team |                  2/2 |                          13.5 |                       0.004263 |
| Inventory | Short   | Solo |                  2/2 |                            10 |                       0.002631 |
| Inventory | Short   | Team |                  2/2 |                          18.5 |                       0.005934 |
| Queue     | Long    | Solo |                  1/2 |                          15.5 |                       0.005010 |
| Queue     | Long    | Team |                  0/2 |                            24 |                       0.007727 |
| Inventory | Long    | Solo |                  2/2 |                            12 |                       0.003740 |
| Inventory | Long    | Team |                  0/2 |                            24 |                       0.007318 |

For these short contracts, the team cost about 1.96 times the queue solo median and 2.26 times the inventory solo median. The four long-history team flows all reached the case limit, despite correct files. The selector fix therefore does not establish reliable or cheaper long-history collaboration. Additional bad generated expectations and repeated inspection remain visible in the traces.

Neither phase observed an actual reused verification result: the first recorded 11 fresh `verification_run` calls, and the second ten. The tool supports reuse and its invalidation tests pass, but these small workloads do not demonstrate a practical saving from it. Ordinary shell checks also occur outside that tool. Do not force extra discovery calls merely to reuse a millisecond-scale check; measure expensive repeated checks separately.

Validation after the production changes: 162 application tests, three browser scenarios, lint, formatting, type checks and production build passed. No measured source file changed during the second phase, and its manifest hash was verified. The changes remain uncommitted; remote CI has not run.

## Interpretation and remaining work

Compare completed, independently correct flows before interpreting cost. Report capped and failed attempts alongside successes. High cache hit ratios and cheap individual requests do not establish useful work when a session keeps re-inspecting correct files. Two repeats of two synthetic contracts are an engineering probe, not a general provider or model ranking.

The next production dataset should include genuine long repository tasks and multiple configured providers. Native thread recovery and the value of reused expensive checks need separate real workloads. The density estimate remains conservative after a high-density request; adaptive calibration is another research question, not tuned here to improve the benchmark. A hard monetary limit for normal application runs remains separate work.

The resulting operating recommendation is to keep direct execution for small indivisible tasks, enable collaborators for a distinct useful contribution, and avoid shrinking the normal context to 8k as an assumed cost optimization. The next implementation priorities are compact continuity across several completed actions, detecting repeated unsuccessful approaches, and a shared run budget covering every collaborator and retry. Their quality and cost effects still need measurement; no automatic team or model routing was introduced here.
