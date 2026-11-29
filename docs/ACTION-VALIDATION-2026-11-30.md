# Short agent action validation, 30 November 2026

The preceding [RTX repository trials](RTX-VALIDATION-2026-11-30.md) produced no accepted tasks. This follow-up isolates four small actions before another full repository budget is spent. It uses the real application, session loop, model admission, command sandbox, file tools and collaboration tools.

## Protocol

The initial runtime is frozen at `5b9dc6e`, including explicit workspace context and truncated-tool recovery. The targeted file-format follow-up uses `79745b4`. Fixtures and prompts are identified by hashes in each record. Each action starts with a fresh Git workspace and a shared run allowance that includes collaborator requests. No production connections or saved credentials are read. Models execute sequentially on native Windows; no paid API or WSL is involved.

| Action       | Requests | Wall deadline | Independent acceptance                                                                                |
| ------------ | -------: | ------------: | ----------------------------------------------------------------------------------------------------- |
| Read         |        3 |          90 s | Successful file read and the fresh token in the final answer                                          |
| Edit         |        5 |         120 s | Real read/edit calls; exact expected file contents; other files preserved                             |
| Command      |        3 |          90 s | Read package scripts, then run a real command with a successful test marker                           |
| Collaborator | 8 shared |         180 s | Exactly one read-only child reads the token; parent receives its completed result with `session_wait` |

Thinking is enabled with 32,768 context tokens and 2,048 output tokens per response, retries disabled and resource capacity one. The complete action plan permits at most 22 physical inference reservations: 19 across the actions and three transport preflight calls. Output allowance and task size differ from the earlier repository trials. No throughput or quality comparison treats them as identical tasks.

Host acceptance reads final files inside OS isolation. Successful tool receipts and completed child sessions are required; a model's assertion that it succeeded cannot pass a case. Changes to check files, unrelated files or missing final contents fail acceptance. Raw prompts, reasoning, private errors, endpoints and credentials remain outside public summaries.

Four deterministic integration cases exercise these contracts with actual tools and reject bare success reports and altered checks. An offline control first runs the deliberately incorrect fixture and confirms failure, then confirms that the expected implementation passes. A failed nested-sandbox setup was retained with zero inference; the controls then passed outside the outer sandbox, with Buro's own command isolation active.

## Truncated tool arguments

The new checks reproduced an adapter problem shared by Ollama, OpenAI-compatible and DeepSeek. When a response ended with `length` in the middle of a JSON tool argument, eager parsing failed before the session loop received its incomplete terminal. The existing loop therefore could not discard the proposal and ask for a complete next action.

Commit `5b9dc6e` preserves unparseable argument text as opaque data only for a `length` response. The session loop marks those proposals unexecuted and continues within the same request allowance. A later complete, valid call can execute normally. Completed malformed calls still fail; missing identities, conflicting IDs and missing transport terminals retain their existing validation. No JSON repair or partial execution is performed.

Six integration cases cover truncated and completed malformed arguments across the three transports. They failed on the old truncated path and pass after the change. They assert no partial effect, one later legitimate effect and preservation of reported token usage. Existing portable transport, reasoning-continuity and work-budget checks also pass.

## Live observations

The [9B record](assets/research/actions-qwen9b-2026-11-30.json) passed all four actions using 18 inference reservations including preflight. The [35B record](assets/research/actions-qwen35b-2026-11-30.json) used 19 reservations; its real read-only collaborator completed correctly, while the other actions exhausted their allowances before a final answer. In those three cases, the requested read, final edit or test execution did occur and final file checks passed. An unfinished flow remains a failure even when its side effect is correct.

| Action       | Qwen 9B      | Qwen 35B     | 35B observation                                                                         |
| ------------ | ------------ | ------------ | --------------------------------------------------------------------------------------- |
| Read         | Pass, 9.2 s  | Fail, 18.3 s | Two directory listings and then the read consumed all three requests                    |
| Edit         | Pass, 11.3 s | Fail, 20.9 s | Two failed exact matches, then a correct edit; no final response within the allowance   |
| Command      | Pass, 9.9 s  | Fail, 9.2 s  | Actual test passed, but no final response within the allowance                          |
| Collaborator | Pass, 19.2 s | Pass, 21.6 s | Exactly one read-only child read the token and the parent received its completed result |

Both command cases actually ran `node --test checks/value.test.mjs`; neither installed dependencies or synthesized a success marker. The command oracle was subsequently tightened to require an actual fixture test command as well as its terminal marker and exit code. A test rejects a fabricated echo carrying the same marker. Historical records retain their as-run harness hashes. The [initial fixture/oracle source](assets/research/action-cases-initial-2026-11-30.mjs.txt) matches the helper hash in all three short-study manifests; the other original harness files are available at checkpoint `daaee35`.

The native 35B profile and CUDA placement match the preceding RTX checkpoint: 32K actual context, one slot, 28 layers of CPU experts, six threads, Q8_0 KV cache and the pinned adapted template. Direct NVIDIA observation matched its native process and showed 8,967 MiB of device use. The previous 9B model had been unloaded first. This is a practical comparison of different profiles, not a controlled model ranking.

## Editable text correction

The failed 35B edit calls supplied three spaces before `return`, while the file had two. `read_file` returned numbered text such as `3:   return 1;`: one separator space followed by the file's two indentation spaces. A model could copy the separator into its exact-match input. Its third edit succeeded by matching only `return 1;`. This concrete trace identifies an avoidable presentation ambiguity, without proving it caused every earlier matching failure.

Commit `79745b4` returns exact source text in the existing `content` field, with the first line and total line count kept as separate metadata. It removes inserted line-number prefixes and their separator rather than duplicating the source in another field. File matching remains exact. Two integration cases reproduce failed copy/edit behavior on the old format and verify directly editable fragments, unchanged whitespace and full LF/CRLF contents after the change.

The [single 35B edit follow-up](assets/research/actions-qwen35b-edit-raw-2026-11-30.json) kept the same five-request allowance and passed in 20.4 seconds. It used two reads, one successful edit and a final response: four model requests, zero failed tools and 277 output tokens, versus five requests, two failed edits and 570 output tokens previously. Including preflight, the follow-up made seven reservations within its limit of eight. This one observed repeat supports the concrete correction; it does not establish a general speedup or statistical completion gain. The original failed run remains published.

A full solo/team repository repeat uses runtime `79745b4` on 9B with frozen task source `cafb29c`, the original 20 shared attempts and 480-second deadline per case. The initial 35B read and command flow failures still require resolution before another full 35B repository budget is justified. Passing small contracts is a prerequisite for a further repository trial, not proof of general coding ability or task-level savings.

## Full repository repeat

The [full 9B record](assets/research/actions-repository-qwen9b-2026-11-30.json) contains 43 inference reservations, including three preflight calls and one cancellation with unknown terminal usage. Both cases exhausted their original 20-attempt allowances.

| Mode | Execution | Target | Types | Lint | Flow       | Assignment shape |
| ---- | --------: | ------ | ----- | ---- | ---------- | ---------------- |
| Solo |   278.9 s | Pass   | Pass  | Fail | Incomplete | Solo matched     |
| Team |   396.5 s | Fail   | Fail  | Fail | Incomplete | No collaborator  |

Solo changed only allowed files. Full acceptance failed because the flow did not complete and lint reported 12 errors: trailing whitespace and formatting, plus an unused argument. The generated patch was not manually corrected to turn the failed trial into a success.

The trace still contains an invented absolute directory despite the explicit workspace fact, and repeated whole-suite `npm test` calls instead of a focused Node test invocation. Appending a filename to that frozen source's npm script retains its existing full-suite patterns. Some self-hosted process-isolation checks then encounter nested OS sandbox restrictions. These environment failures are distinct from the protected host target checks, which passed for the final solo code. Raw file text removes one demonstrated edit ambiguity; it does not prevent stale matches, inappropriate commands or unnecessary exploration.

The team case changed only allowed files but never created a collaborator, despite an explicit request. It performed eight file reads, six read-only shell commands, one exact edit and five full-file writes. Protected target, types and lint all failed. Two exact successful read/result repeats were observed in team, versus zero in solo; these narrow counters do not measure all repeated reasoning or similar commands.

The isolated collaborator tests and both live short collaborator cases passed. This distinguishes a usable collaboration mechanism from reliable autonomous use of it in the larger task. The remaining questions concern following the requested assignment shape, choosing focused documented checks and finishing within the shared allowance. The observed improvements are compatible with several runtime changes and sampling variation; this single repeat cannot attribute a completion or cost gain to one change. No repository-completion or dollar-saving claim follows.

After validation, the owned temporary native 35B task was stopped and unregistered, its port was confirmed closed, its local credential copy was removed, and the 9B model was unloaded. The ordinary Windows Ollama API remained available. All failed cases and private traces remain available; exported records omit private execution data.

## Reproduction

`node tooling/research/rtx-validation.mjs --suite=actions` prints the free plan. Add explicit `--prepare --source=REV --revision=REV` for offline controls, or `--live`, a private endpoint and an installed model for inference. `--case=read|edit|command|collaborator` selects one bounded action; it does not increase that action's allowance. Native llama.cpp uses the existing explicit credential-file and observed-profile options. `summarize-rtx.mjs` exports acceptance checks and metering without raw execution data.

## Project research and complete small workflows

The project connection itself does not call a model. The new **Research project** action uses existing tasks and runs with read-only source access, the selected model and editable limits. Its assignment asks for repository instructions, architecture, structure, entry points and actual manifest scripts, including the distinction between whole-suite and focused checks. The initial dialog shows a 12-attempt limit, which the user can change. A result is saved only after explicit review through **Save as project context**, using existing project materials. The saved text identifies the source run and base and can be edited. Future tasks receive the ordinary material reference; no additional project store, scanner or automatically injected inventory was retained. These conveniences do not by themselves establish a cost or completion improvement.

The browser test confirms that no run starts on connection or opening the dialog, the selected research limit and read-only access reach the run, source files stay intact, reviewed notes become a project-level material and its reference reaches a later task. Production build, type checks and the integration check for main/helper instruction isolation pass.

Shared defaults now explicitly honor a requested delegation choice. Main-session instructions have a separate frame explaining that general delegation advice yields to the explicit assignment while shared constraints continue to apply. Collaborators receive their own instructions and the shared policy. Access enforcement and model selection use the existing APIs; the engine does not dispatch by a role name or force every task through a team.

`--suite=workflow` composes reading, one exact repair, actual test and lint execution, and a completed final answer. Its team case additionally requires exactly one completed read-only helper, a source read by that helper and the parent's receipt of its completed result. The fixture documents both package scripts. All unrelated files and protected checks must retain their original bytes. A deterministic real-tool integration covers both modes and rejects bare success reports and modified check files.

The live plan freezes runtime `1943bac`, uses Qwen 9B on native Windows Ollama with thinking, 32K context, 2,048 output tokens, retries disabled and capacity one. Two solo repetitions allow 10 shared attempts and 180 seconds each; two team repetitions allow 12 shared attempts and 240 seconds each. The four-case plan permits at most 47 physical inference reservations including three preflight calls. This is a small process-completion check, not the earlier full repository task or a model ranking.

The [complete workflow record](assets/research/workflow-qwen9b-2026-11-30.json) contains 43 physical reservations and one intentional cancellation with unknown terminal usage. Both solo cases passed every check. Both team cases completed the edit, actual test and lint, and the requested read-only collaborator exchange, but exhausted the shared allowance before a final parent response. They remain failed flows.

| Repetition | Mode | Physical task requests | Execution | Full acceptance         |
| ---------- | ---- | ---------------------: | --------: | ----------------------- |
| 1          | Solo |                 9 / 10 |    24.7 s | Pass                    |
| 1          | Team |                12 / 12 |    56.7 s | Fail: no final response |
| 2          | Solo |                 7 / 10 |    21.0 s | Pass                    |
| 2          | Team |                12 / 12 |    51.2 s | Fail: no final response |

There was exactly one actual read-only child in each team case. In the first, an unsuccessful start using an unavailable agent description led to an extra discovery/recovery step before the valid inline child. Exact cross-session read/result repeats were three and five, totaling 643 and 1,310 duplicate output bytes. Independent review can legitimately reread source; these observations show overhead rather than a broken file cache. The shared ledger includes the budget-denied next attempt, which is not an extra physical dispatch.

This demonstrates two completed small solo tasks and functioning requested collaboration on this fixture. It does not establish reliable large-task completion, a general team benefit or savings from project research. The fixture, assignment and instruction framing differ from the earlier full-repository cases, so their results cannot isolate the effect of one prompt change. All attempts were local; the model was unloaded afterward and GPU use returned to its 730 MiB idle sample while Ollama remained available.
