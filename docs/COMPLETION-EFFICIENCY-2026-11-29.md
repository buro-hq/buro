# Completion and repeated-work study, 29 November 2026

This follow-up tests whether the current runtime helps agents turn observed work into a completed repository task within a shared allowance. RTX/model comparisons are a later stage.

## Local changes

Progress observations retain the latest unresolved failures instead of continuing to show an older failure after a later observed success of the same command. Unrelated failures remain visible, and full history is unchanged. A success is still historical evidence; later edits or external state can require another check.

For budgeted work, a tool observation stores a frozen shared-budget snapshot. Its portable request representation includes concise allocation information without an extra `work_read` inference round. Saved raw output is unchanged, identical observations keep their repetition identity, and existing context entries remain appendable. Concurrent participants can consume more after the snapshot. Failure to read this optional planning information cannot discard an already observed tool result.

Editable default instructions ask for a concrete unresolved reason for another read, check or delegation. They recommend recovering existing collaborators, using focused checks and reporting a precise environment blocker. They do not terminate work automatically, change explicit user instructions, require a fixed team or impose a quota-based application rule.

These changes belong to shared session/context code, not a DeepSeek-specific branch. Native backends receive portable history at host-turn boundaries; internally owned native turns still have their own tool loop. Host request limits do not bound those internal generations, and native dollar admission remains unsupported. Live effectiveness evidence below covers one portable provider only.

## Comparison protocol

The baseline is `da6fad4`, immediately after the structural refactor. The candidate is `19e3ac4`, an immutable commit containing the changes above. Both runtimes operate on the same frozen Buro source, `cafb29c`, with controlled reintroductions of connection admission and verification fail-fast bugs. These are actual repository modules and tests, rather than independent toy implementations, but the defects are deliberately introduced.

Each task is attempted solo and with one collaborator, once for each arm: eight planned cases. Arm order is counterbalanced between task/mode combinations. There is no seeded conversation history. Thinking is enabled, context is 32,768 tokens, output allowance 4,096 and transport retries are disabled. Per-case limits are 20 shared attempts, USD 0.06 of application allocation and a 180-second execution deadline.

A single physical-request guard covers all arms: at most 160 requests and USD 0.25 allocated at peak rates. Unknown terminal usage retains its reservation. The journal is written before dispatch and updated after reported settlement. This is a conservative configured estimate, not a provider invoice. [Official rates](https://api-docs.deepseek.com/quick_start/pricing/) were checked for the execution day; the dated rate sheet is retained with the report.

Before any inference, protected host checks must pass on the fixed source, fail on each regression, and type checks must pass on the original source. Generated changes remain in isolated workspaces. Independent acceptance requires the target checks, permitted changed paths, types, changed-file lint and an actually completed flow. Collaborator shape and repeated work are reported separately. Wall time includes host verification; execution time is retained separately.

One case per combination is exploratory. Prompt and context changes are evaluated together; this study cannot isolate their individual effects, cache warmth or a universal savings percentage. Earlier 32-attempt results are historical and are not pooled with this matched comparison.

## Results

All eight cases ran, producing four complete matched pairs. Both fixed-source controls passed and both regressions failed their protected checks before inference. The [public snapshot](assets/research/completion-efficiency-2026-11-29.json) retains every attempt, outcome, allowance and harness hash without private prompts, credentials or raw execution logs.

Neither arm completed an accepted task: baseline 0/4, candidate 0/4. Seven flows reached the shared 20-request limit. The candidate admission/solo flow failed after ten physical requests because the model returned malformed JSON/tool arguments; its reported usage is still accounted for. A cheaper unfinished flow is not a savings result.

| Task         | Mode | Arm       | HTTP requests | Target and paths | Types | Lint | Execution seconds | Estimated USD |
| ------------ | ---- | --------- | ------------: | ---------------- | ----- | ---- | ----------------: | ------------: |
| Admission    | Solo | Baseline  |            20 | Pass             | Pass  | Fail |             101.7 |      0.017973 |
| Admission    | Solo | Candidate |            10 | Fail             | Pass  | Fail |              72.4 |      0.009613 |
| Admission    | Team | Baseline  |            20 | Pass             | Pass  | Fail |              74.6 |      0.010525 |
| Admission    | Team | Candidate |            20 | Pass             | Pass  | Fail |             120.4 |      0.014412 |
| Verification | Solo | Baseline  |            20 | Pass             | Pass  | Pass |              80.4 |      0.012156 |
| Verification | Solo | Candidate |            20 | Pass             | Pass  | Pass |              92.1 |      0.016909 |
| Verification | Team | Baseline  |            20 | Fail             | Pass  | Pass |              71.2 |      0.010475 |
| Verification | Team | Candidate |            20 | Pass             | Pass  | Pass |             106.1 |      0.012238 |

Target/path acceptance was 3/4 in each arm, types 4/4 and lint 2/4. All solo cases stayed solo; each team case created exactly one direct collaborator and no nested collaborators. Both candidate collaborators completed, but their parents exhausted the shared allowance. Host quality checks after execution do not turn an unfinished agent flow into a completed one.

| Meter                                 |  Baseline | Candidate |
| ------------------------------------- | --------: | --------: |
| Physical requests                     |        80 |        70 |
| Reported input tokens                 | 1,199,634 |   988,705 |
| Cached input tokens                   | 1,048,576 |   859,264 |
| Cached share of reported input        |    87.41% |    86.91% |
| Reported output tokens                |    42,209 |    51,963 |
| Summed execution seconds              |     327.9 |     391.1 |
| Estimated USD                         |  0.051130 |  0.053172 |
| Exact repeated read observations      |         5 |         5 |
| Cross-session subset of those repeats |         5 |         3 |
| Compacted requests                    |         3 |         3 |

The candidate cost more despite fewer requests and input tokens, because reported output cost outweighed the input reduction. Its early malformed-response failure also makes aggregate request reduction unsuitable as an improvement claim. Cached input was substantial in both arms; cache hits did not establish useful completion. Counterbalanced ordering does not isolate provider cache state.

Total known configured cost is USD 0.104302 at the execution day's Sunday rates. Conservative peak-rate allocation is USD 0.208603, below USD 0.25. All 150 dispatched requests have terminal reported usage; no unknown reservations remain. HTTP success refers to transport completion, not task success. No paid retries or follow-up series were added.

## Repeated work and decision

The new defaults changed tool selection, but did not establish an efficiency gain. Candidate `verification_run` calls increased from 3 to 10 while ordinary shell calls fell from 39 to 16. `verification_list` fell from 2 to 0, and `work_read` increased from 3 to 6 even though ordinary tool observations now carry budget information. Explicit verification reuse was not adopted reliably. Read-only shell calls also increased from 13 to 24, so fewer `read_file` calls alone would be a misleading improvement metric. Exact-repeat counters miss differently worded commands and overlapping investigations.

In both admission/team cases the parent consumed nine model turns before handing off implementation. The candidate then completed helper checks but ran another combined check before exhausting its allowance. These traces identify planning and completion problems; they do not justify disabling independent review or automatically trusting model-written summaries.

The verification scenario also exposed macOS nested `sandbox-exec` failures inside existing application integration tests. Agents spent attempts investigating that environment limitation. Protected host acceptance uses an injected shell adapter inside the outer isolation; model-visible application tests remain subject to nesting restrictions. Both arms share this setup, but it limits generalization to Linux/RTX and to tasks with directly runnable checks. Three admission implementations left formatting issues; the malformed-response case retained the regression's unused parameter. Types alone did not establish repository acceptance.

Keep the provider-neutral correctness changes: superseded failures should not remain unresolved, completed tool output must survive optional budget-read failure, and agents should receive bounded, frozen allocation context. Local tests establish those properties. Do not claim lower task cost, prescribe a fixed team, raise budgets automatically or add silent inference retries based on this series. Further completion improvement remains open; these advisory instructions are insufficient for this model/protocol. RTX validation is a separate next step and was not started here.

## Reproduction and local validation

`node tooling/research/completion-efficiency.mjs` prints a free plan. `--prepare --source=cafb29c --baseline=da6fad4 --candidate=19e3ac4` runs controls without inference. Live execution additionally requires `--live`, an explicit saved connection, a dated rate file and the finite guard above. Paid calls are excluded from CI.

`node tooling/research/summarize-completion.mjs PRIVATE_STUDY_DIRECTORY PUBLIC_JSON` publishes metering and outcome evidence. Its regression test checks that unmatched failures remain visible and private execution fields are omitted. Context/progress tests cover frozen prefix stability, bounded compaction, reload, resolved versus unrelated failures, and optional budget-read failure. The implementation passed 208 unit/integration tests, three browser scenarios, lint, formatting, types and build before this series; publication adds one focused summary test.
