**Small coding completion and optional review limits, 30 November 2026**

The small implementation is accepted independently: MiMo produced the correct guard and six regression tests, completed its run and returned a final answer in 66.6 seconds and 13 physical requests. The final answer's evidence is weaker than its wording: checks were piped through `tail`, so the recorded shell status and echoed `$?` do not reliably establish each checker's exit code. Separate unpiped checks passed. Code acceptance and full report acceptance are recorded separately.

**Product change.** Review remains disabled by default, with one editable participant. `maxRounds`, `maxInspectionTurns` and `maxReportTurns` now all default to `null`. Existing numeric settings remain authoritative. An older saved review configuration without stage limits no longer silently inherits 4/2 limits. The API regression covers fresh defaults, saved explicit limits and missing fields; existing tests continue to cover explicitly limited review. The real application settings were inspected read-only, not rewritten.

Shared work budgets, per-child `maxRequests` and the optional `reportRequests` reservation remain explicit invocation settings. Workspace isolation and read-only permissions are unchanged. The small trial's 16-request / 180-second guard belongs to its harness and run options, not the production defaults.

**Trial.** The isolated task fixes `isBrowserApp` in an owned copy of basic-context-resolver. Empty and whitespace-only names must return false, while known browsers and partial-name matches keep their behavior. Only that function and a new test file were allowed to change. This is a known defect exercised earlier, not an unseen task or a representative reliability estimate.

Runtime sources and the harness were frozen with hashes. MiMo 9B Q4_K_M used native Windows Ollama on RTX, 32K context, 2048 output tokens, thinking enabled and transport retries disabled. There was no warm-up inference, planner, model reviewer or reserved reporting phase. Before inference, the original 40 tests passed, the independent nine-case check exposed the original defect, and the reference fix passed that check and TypeScript. The model could not access the oracle, reference control, historical trials or original projects.

| Observation                     | Result                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| Completion                      | `completed`, 66.6 seconds, 13 requests out of 16                                       |
| Source change                   | One guard after trimming; text outside `isBrowserApp` is unchanged                     |
| New tests                       | Six cases in `src/__tests__/empty-browser.test.ts`                                     |
| Independent behavior check      | Nine cases pass                                                                        |
| Independent project checks      | 46 tests, ESLint, TypeScript and complete build pass                                   |
| Regression sensitivity          | On baseline source, three new tests fail and three pass; candidate source restored     |
| Final answer                    | Returned, describes actual changed paths and the correct test count                    |
| Evidence limitation             | Four check commands used pipelines; checker exit codes were not reliably captured      |
| Tool mistakes / output cutoff   | Two unavailable `bash` calls, then recovery to advertised tools; no output-length stop |
| Source projects and RTX cleanup | Original Git statuses unchanged; selected model unloaded                               |

No manual correction was made to the candidate, and its patch was not applied to the user's original project. The new tests include actual tab and newline escapes, browser and non-browser cases. The red control failed on assertions about the defect, rather than an import or infrastructure failure.

**Report audit.** The model invoked all four requested checks, and their output agrees with the independent successful checks. Its `TSC_EXIT=0` and `BUILD_EXIT=0` strings, however, echo the preceding pipeline's status after `tail`. They cannot prove the individual `tsc` or build status. The ordinary command tool advertises this shell behavior; `verification_run` already uses `bash -o pipefail -e` for checks. This trial does not justify changing ordinary shell semantics or adding a model-specific branch.

The model's statement that no checkpoint was saved should also distinguish its own unsaved work notes from the host-generated run checkpoint, which exists and contains four command observations. The final report is therefore not treated as fully reliable evidence even though its source change and final test count are correct.

The raw harness reports `accepted=false`: its conservative matcher recognizes none of the wrapped commands. That is not evidence that checks were absent. The separate audited verdict records `codeAccepted=true`, `finalReportEvidenceAccepted=false` and overall `accepted=false`; raw history and the candidate were preserved.

Reported usage is 99,483 input, 87,679 cached input and 2,324 output tokens across 13 completed attempts. There are zero unknown attempts. The ledger's partial flag reflects missing pricing, not missing token reports; no monetary savings are inferred.

**Local validation.** All 256 unit/integration tests and `npm run check` passed. The browser scenario initially found a previously ambiguous global text locator because both the run checkpoint and Work checkpoints tab contain the same question. Its assertions now select the intended tab panel; the scenario passed after that test-only correction. No UI or production behavior was changed for that failure.

Raw report, checkpoint, workspace and frozen runtime: `artifacts/mimo-bonsai-2026-11-30-1/small-browser-completion-1`. Harness: `small-completion.mjs`; separate audit: `audit-small-completion.mjs`. The raw model answer is retained as `model-final.md`. Sanitized [JSON](assets/research/small-task-completion-2026-11-30.json) keeps code acceptance separate from report evidence. No additional inference or budget extension followed this trial.

The subsequently authorized [verification selection follow-up](VERIFICATION-SELECTION-2026-11-30.md) updates advisory guidance and shell feedback, then checks two separate small tasks. Both use the existing verification runner for checks; generated tests and final-answer accuracy remain independently assessed. Its results and request accounting are separate from this original trial.
