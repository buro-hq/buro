# Native Windows RTX restoration and validation, 29–30 November 2026

The Windows Ollama API was reachable while its native engine files were missing. Restoring the matching engine package and restarting its existing task recovered CUDA execution. Transport smoke checks pass. Repository completion and decoding speed are measured separately below.

## Restoration

The active Windows installation reported Ollama 0.40.16. Its `lib` directory contained a shortcut but no native engine. The first Buro preflight returned HTTP 500; a separate 16-token diagnostic request identified the missing `llama-server.exe`. Metadata availability did not establish generation readiness.

Downloaded the [official Windows AMD64 package for 0.40.16](https://github.com/ollama/ollama/releases/tag/v0.40.16), checked its published SHA-256, and moved its engine directory into the existing installation. The main `ollama.exe` matches the official package; models and settings were retained. The restored native server exited successfully on `--version`.

The already running daemon had cached CPU-only discovery while the engine was absent. Its initial restored preflight successfully called a tool, received its result, cancelled a client stream and recovered, but the model API reported zero GPU residency. That CPU setup was stopped and is retained as setup evidence. The existing Windows scheduled task was then restarted. Its exported definition remains unchanged. WSL was neither used nor installed.

[Restoration receipt](assets/research/rtx-restoration-2026-11-29.json) records the 1,618,244,995-byte archive, its SHA-256, the native server hash/build, 74 restored files, task preservation and a CUDA sample. Hardware is an RTX 3060 with 12 GB VRAM and driver 610.88. A generation sample used about 9.9 GB of total device memory at 94% utilization. This is a utilization sample, not a sustained benchmark. Model API memory estimates are distinct from `nvidia-smi` device totals.

## Protocol

Both task controls operate on frozen Buro source `cafb29c` with the same deliberately reintroduced admission regression used in the preceding [cloud comparison](COMPLETION-EFFICIENCY-2026-11-29.md). Fixed source must pass protected target tests and types, while the regression must fail the target tests before inference. A task passes only after a completed agent flow, protected target checks, allowed changed paths, types and changed-file lint. Solo/team shape is reported separately.

Thinking is enabled, context is 32,768 tokens, output allowance is 4,096, retries are disabled, resource capacity is one and each task has 20 shared model attempts with a 480-second wall deadline. A normal solo/team study admits at most 43 physical inference reservations including three preflight calls. An explicitly selected solo-only study admits at most 23. Commands run offline inside OS isolation and model edits remain in isolated workspaces. No paid/cloud provider is configured for these runs. Local dollar cost is not inferred from token counts.

The post-restoration preflight checks a structured tool request, a controlled fresh-token tool result, client cancellation and subsequent response recovery. Reported positive GPU residency is required before task execution. Cancellation followed by recovery does not establish the exact time GPU computation physically stopped. The portable HTTP transport does not exercise Codex-native process or thread reuse.

## Setup and original runtime

The [missing-engine attempt](assets/research/rtx-missing-engine-2026-11-29.json) records one HTTP 500 with unknown usage and no coding case. One separate manual diagnostic request also returned HTTP 500. The [CPU setup](assets/research/rtx-cpu-setup-2026-11-29.json) retains three smoke attempts and an interrupted initial task reservation; no case acceptance was recorded. Unknown terminal usage remains unknown.

The [original-runtime Gemma study](assets/research/rtx-gemma-before-fix-2026-11-29.json) used runtime `d4b9486` on CUDA. Solo reached the 480-second deadline without fixing the target defect. The team case was deliberately stopped after 330.9 seconds when a host continuation incompatibility was identified. It is not a completed matched team trial. Both cases retain their files, statuses, metering and failed host acceptance; neither is counted as an accepted task. The study made 28 inference reservations, including three smoke calls. Three requests lack terminal usage because of cancellation or interruption.

## Continuation correction

Buro saved and forwarded private continuation, but inserted a new user message after every truncated response. Ollama's [Gemma renderer](https://github.com/ollama/ollama/blob/v0.40.16/model/renderers/gemma4.go#L97) includes assistant thinking only after the final user message. Its [Qwen 3.5 renderer](https://github.com/ollama/ollama/blob/v0.40.16/model/renderers/qwen35.go#L299) uses the same boundary for the relevant variant. A new user turn can therefore remove the truncated reasoning from the rendered model prompt even when its JSON field is sent.

In the original Gemma trace, several 4,096-token reasoning-only responses increased wire bytes while reported input tokens barely increased. This is consistent with the renderer rule. It identifies a host/adapter interaction, rather than proving that every repeated thought or failed task was caused by it.

Commit `056416f` adds an adapter capability for assistant-boundary reasoning continuation. The session core uses it only for a truncated reply with private continuation, no visible content and no tool proposals. It keeps the assistant boundary instead of adding a synthetic user turn. Ordinary partial answers and incomplete tool proposals keep their prior recovery behavior; incomplete tools are never executed. Admission and evaluation wrappers preserve the capability. No provider or model name controls session behavior.

Three integration cases exercise the actual Ollama wire path, model admission, private state and session loop. The reasoning-only case failed on the old implementation and passes after the change. The other cases verify that partial visible output and truncated tool proposals retain their boundaries and cannot cause partial tool effects. Private reasoning remains absent from public history. The full check/browser CI passed for this commit.

## Speed and task results

Short CPU setup responses reported about 10–12 decoded tokens/s. The restored CUDA preflight reported 78.6 and 86.2 tokens/s, with 13.3 seconds of cold loading. Initial coding responses reported 73.7 and 78.3 tokens/s; a 4,096-token response reported 62.1 tokens/s. These are server output-token counts divided by server decoding durations, including reported thinking tokens. They exclude loading, prompt processing, tools and host QA. The short CPU/GPU probes do not establish a task-level speedup.

All planned trials have ended. The following runs use corrected runtime `056416f`; none passed full acceptance. Durations cover execution until completion, failure or interruption; final host QA adds time. A shape failure means the requested collaborator was never started, so these rows cannot establish the overhead or benefit of a functioning team.

| Model / mode           | Execution | Outcome                             | Target | Types | Lint | Assignment shape |
| ---------------------- | --------: | ----------------------------------- | ------ | ----- | ---- | ---------------- |
| Gemma, solo            |   301.4 s | Shared attempt limit                | Fail   | Fail  | Fail | Solo matched     |
| Qwen 3.5 9B, solo      |   193.2 s | Shared attempt limit                | Fail   | Fail  | Fail | Solo matched     |
| Qwen 3.5 9B, team      |   407.1 s | Shared attempt limit                | Fail   | Pass  | Fail | No collaborator  |
| Qwen 3.6 35B A3B, solo |   480.5 s | Wall deadline                       | Fail   | Pass  | Fail | Solo matched     |
| Qwen 3.6 35B A3B, team |   415.9 s | Malformed model JSON/tool arguments | Fail   | Pass  | Fail | No collaborator  |

The [corrected Gemma record](assets/research/rtx-gemma-after-fix-2026-11-29.json) contains 23 inference reservations including preflight. It made 13 edit calls: 12 failed exact-find matches; one changed the wrong scope. Its final source referenced undefined names. There was one reasoning-length response, compared with six in the original two-case study. The corrected prefix was exercised and reported input grew to roughly 20K tokens, but this is not a paired quality improvement or an accepted fix. The exact edit matcher was not weakened to accommodate model output.

The [Qwen 9B record](assets/research/rtx-qwen9b-2026-11-29.json) contains 43 reservations. Solo attempted nine edits and two commands. The requested team instead performed six full-file writes and four verification calls without creating a helper. Both exhausted the shared limit. Budget-denied attempts can appear as a 21st session-ledger entry; the rejected attempt does not become an extra physical inference reservation.

The [Qwen 35B record](assets/research/rtx-qwen35b-2026-11-30.json) contains 36 reservations, including three smoke calls. Solo changed only the allowed transport file and fixed one target assertion, but the second target check failed, lint failed and the flow was interrupted at the deadline. It spent time trying an unavailable `tsx` package offline and guessed an incorrect absolute working directory. The team-shaped trial also made one edit, failed the protected target checks and stopped on malformed JSON/tool arguments after a long response. It had no collaborator. No generated model patches were applied to the main repository.

Weighted server decoding rates, summing available output tokens and their decoding durations, were 64.1 tokens/s for corrected Gemma, 48.4 for Qwen 9B and 37.1 for Qwen 35B. Qwen 9B short responses were around 47–51 tokens/s; Qwen 35B short responses were around 38–40. Unknown terminal samples are excluded. These are observations of different model/engine profiles, not controlled model rankings or whole-task throughput.

### Native 35B profile

The 35B trial used the existing native Windows llama.cpp b12359 CUDA 12.4 profile with a 22,497,667,392-byte adapted text-only Q4_K_M GGUF, alias `qwen3.6:35b-a3b-q4_K_M`. The published record includes the engine SHA-256; a complete weight-file hash was not measured. CPU experts were placed in the first 28 layers with six CPU threads, remaining supported layers on GPU, Q8_0 KV cache, flash attention and one slot. Actual server context was 32,768 tokens. The profile used temperature 0.6, top-p 0.95, top-k 20 and min-p 0; these settings and its adapted template differ from the Ollama profiles. The llama.cpp [server documentation](https://github.com/ggml-org/llama.cpp/blob/b12359/tools/server/README.md) defines the SSE timing counters used for its decoding rate. Client wall time is not used as native decoding duration.

Direct NVIDIA observation before the trial matched the native process to CUDA and showed 8,967 MiB total device use. Models were run sequentially; the 9B model was unloaded before 35B started. A temporary Windows scheduled task provided a 30-minute outer guard without changing the existing permanent profiles. After both cases, only that owned temporary task was stopped and unregistered. A subsequent check found its port closed, GPU use back to 730 MiB at 0%, and the ordinary Ollama task/API still running. The owned temporary local credential copy was removed. No WSL was involved.

The [9B model](https://huggingface.co/Qwen/Qwen3.5-9B) is dense; its local model metadata exposes no expert fields. The CPU-expert placement profile used for 35B therefore does not apply to it. Moving ordinary 9B layers to CPU was not tested as an acceleration and is not proposed here.

### Cache and remaining work

Reported cached input divided by total reported input was 95.8% for corrected Gemma solo, 88.9%/85.0% for Qwen 9B solo/team, and 93.7%/93.2% for Qwen 35B solo/team. These are token-weighted aggregates across repeated prompt submissions, not fractions of the repository cached or measures of accepted-task savings. Native `cache_n` and uncached `prompt_n` are also retained. Cache reuse is observable even when a task fails.

Exact successful read/result repetition was two for corrected Gemma and zero for both modes of Qwen 9B and 35B. This narrow counter compares tool arguments and returned results; it cannot rule out semantic rereads, similar commands, failed-call repetition or reasoning loops. There were no cross-session reads to compare in the requested team cases because no helpers were started. More aggressive read caching would not address the main observed failures.

Commit `2722810` separately adds the tool workspace as request-scoped system data before bounded context projection. Relative paths and the shell starting directory are now explicit, with a stable value within a turn and a refreshed value when the workspace changes. Saved public history is unchanged. An integration test covers stability, refresh and history isolation, and CI passes. This change follows the observed incorrect-directory command; it was **not** included in the recorded live runtimes, so no live completion gain is claimed.

The next useful validation should isolate file editing, an offline repository command, malformed/truncated tool arguments and actual collaborator startup before spending another full repository budget. Keep protected final QA and report shape failures directly. A further full trial should use a frozen runtime containing the workspace correction and a predeclared budget; repeating these failed runs with higher caps would not demonstrate lower cost. A single regression and these small samples do not establish reliable completion, a universal model ranking or task-level savings.

## Reproduction

`node tooling/research/rtx-validation.mjs` prints a free plan. `--prepare --source=REV --revision=REV` runs local controls without model access. Live execution additionally requires an explicit private HTTP root endpoint and installed model. `--mode=solo` limits the study to one case; omitting it selects solo and one collaborator. Saved production connections and credentials are not read. Paid/live calls are excluded from CI.

`--transport=llama-cpp` selects the pinned native adapter and additionally requires `--api-key-file=PRIVATE_FILE` and `--native-metadata=PRIVATE_FILE`. The metadata must identify the selected model, observed GPU residency and 32K context; actual model alias, context and slot capacity are checked through the API before inference. The API key is supplied privately and its file is excluded from agent command access. The adapter advertises assistant-prefix reasoning support explicitly; ordinary OpenAI-compatible cloud adapters are unchanged. Each report records its runtime/source revisions and as-run harness hashes. Later harness checks do not rewrite historical evidence.

`node tooling/research/summarize-rtx.mjs PRIVATE_DIRECTORY PUBLIC_JSON` exports whitelisted observations. Its test distinguishes absent usage from a measured zero and excludes raw errors, endpoint identities and private execution fields. UTC-dated artifacts begin on 29 November; the later work crosses into 30 November in Moscow.
