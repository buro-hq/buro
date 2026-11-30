**DeepSeek Flash control, 30 November 2026**

DeepSeek Flash completed the Python invalid-destination task in 41.6 seconds and ten physical requests. The source fix, seven new regression tests and final report pass independent acceptance. No Buro production code was changed for this control, and RTX was not contacted.

The task description, owned source baseline, runtime hashes, oracle and ten fixture documents match the preceding MiMo trial. Both used a fresh run, 32K context, thinking, zero transport retries, at most 16 physical requests and a 180-second deadline. No planner, model reviewer, reporting reservation, warm-up inference or manual candidate correction was used.

| Observation       | DeepSeek Flash                             | Prior MiMo                                |
| ----------------- | ------------------------------------------ | ----------------------------------------- |
| Whole-run time    | 41.6 seconds                               | 180.1 seconds, interrupted                |
| Physical requests | 10                                         | 13                                        |
| Source behavior   | Ten protected cases pass                   | Ten protected cases pass                  |
| New tests         | Seven pass                                 | Nine: five pass, two failures, two errors |
| Final answer      | Completed and consistent with observations | Not returned                              |
| Output allowance  | 8192 tokens                                | 2048 tokens                               |

This is a practical control rather than an isolated model-only comparison. The saved Flash profile uses a larger output allowance, and its largest response reports 3073 output tokens. That difference could affect completion. One trial does not establish general reliability, isolate the cause or justify extrapolating the time ratio to other tasks.

**Acceptance.** The only production edit is a narrow `ValueError` handler around `urlsplit` in `check()`. Invalid destinations produce the specified error and scanning continues. Unrelated source text is unchanged. The seven new stdlib tests cover continued scanning, malformed angle-bracket destinations, valid external/IPv6/anchor links, percent-decoded paths, preserved diagnostics and both CLI exit paths. All pass independently; replacing only the handler with baseline source produces one failure and three errors from the original unhandled URL parsing, demonstrating regression sensitivity.

The model used two separate fresh `verification_run` calls: unittest and AST parsing. Both returned exit 0 with unchanged source fingerprints, and both independent checks pass. The final answer's handler matches the actual patch, its seven-test count is correct, and it distinguishes unrun conversion tests and older Python versions from observed results.

One optional Git inspection failed with exit 128 inside the model sandbox. The trial deliberately denies the parent snapshot, whose Git metadata is referenced by the worktree. Host-side diff inspection succeeded. Flash disclosed the failed inspection rather than claiming to have obtained a diff; this is an explicit research-sandbox limitation, not evidence that the result module failed.

**Connection and accounting.** The control used the saved official `deepseek-flash-thinking` connection with model `deepseek-flash`. Its credential was read from the real application database in read-only mode and supplied to the transport in memory. The study connection contains no persisted API key. The original settings, model connections and projects were not modified. The exact cloud-control command was manually approved after automatic review initially rejected the external source payload; the rejected attempt did not execute.

All ten attempts completed. Reported totals are 108,630 input, 96,640 cached input and 6,314 output tokens, with zero unknown attempts. Pricing was not configured, so no monetary estimate is claimed. The source projects' Git statuses match before and after. There were no new RTX, SSH or Ollama requests and no further inference after this control.

**Evidence.** `artifacts/mimo-bonsai-2026-11-30-1/small-invalid-url-deepseek-flash-1` contains the raw report, separate independent verdict, preserved model answer, frozen runtime and candidate workspace. Harness: `small-invalid-url-deepseek-flash.mjs`; audit: `audit-deepseek-control.mjs`. Sanitized [JSON](assets/research/deepseek-flash-control-2026-11-30.json) records the accepted result and comparison limitations. Prior [MiMo trials](VERIFICATION-SELECTION-2026-11-30.md) remain unchanged.
