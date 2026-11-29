# Repository task comparison, 29 November 2026

The current infrastructure preserves budgets, saved work and resource ownership, but this study does not establish reliable autonomous completion. Eight of eleven dispatched cases produced files that passed the protected target checks. None completed the whole flow within the experiment's limits. Reported cache hits were substantial; repeated investigation and unfinished verification remained expensive.

The [public result snapshot](assets/research/repository-efficiency-2026-11-29.json) contains counters, outcomes and provenance, without credentials, prompts, private reasoning or raw command logs.

## What was measured

Three observed Buro bugs were deliberately reintroduced in isolated copies of the actual repository:

1. Connection replacement losing its concurrency gate and catalogue drafts changing live resource capacity.
2. Overlapping native conversations and incomplete shutdown ownership.
3. A failed verification statement being hidden by a later successful statement and cached as success.

The production runtime and repository baseline were frozen at `cafb29c`; the as-run harness is recorded in `eb4a01f`. Each protected oracle passed on the fixed baseline and failed on its regression before any inference was allowed. Existing tests remained visible to agents; independent host-owned copies determined the result. Agents could edit the affected production file and add one named test file, but could not change existing checks. Generated changes were never applied to the main checkout.

The plan used solo and one-collaborator modes, two repeats and reversed order in the second repeat: twelve cases. DeepSeek Flash thinking was enabled, context was 32,768 tokens, output allowance 4,096, and transport retries were disabled. Each case shared at most 32 model attempts and USD 0.10 across its sessions. A separate physical-request guard capped the entire experiment at USD 0.50 using upper rates. No synthetic history was seeded.

The verification-shell oracle uses a shell adapter inside the existing OS sandbox: macOS refuses nested `sandbox-exec`, which otherwise prevents the application integration test from running inside an agent command. This adapter exercises real shell failures and receipt reuse without weakening the application sandbox. Type checks and lint were run separately on the finished candidate files.

## Results and spend

Ten cases consumed all 32 application attempts. Another team case stopped after ten HTTP requests on malformed JSON or tool arguments. The final solo case was blocked by the experiment allowance before HTTP dispatch. Thus twelve cases were attempted, eleven dispatched, and the second repeat's final connection pair is incomplete.

Among the ten full-allowance cases, five per mode:

| Outcome                                    | Solo | Team |
| ------------------------------------------ | ---: | ---: |
| Target checks passed, permitted paths only |  4/5 |  4/5 |
| Types and changed-file lint passed         |  0/5 |  4/5 |
| Both checks above passed                   |  0/5 |  3/5 |
| Flow completed                             |  0/5 |  0/5 |

This small conditional comparison supports neither a general team ranking nor demonstrated savings. The additional malformed-response case remains in the complete results; it is not discarded as a successful or free attempt.

The main series sent 330 HTTP requests. An earlier setup interruption sent one more request before cleanup. Known reported work totals USD 0.223466 at the configured Sunday estimate rates, or USD 0.446933 at upper rates. Two dispatched requests have unknown usage, including that setup interruption; their full upper reservations remain held. Combined conservative allocation is USD 0.498925, below USD 0.50. These figures are configured estimates and reservations, not invoices. [Dated rate sheet](assets/research/agent-efficiency-rates-2026-11-29.json), [official pricing](https://api-docs.deepseek.com/quick_start/pricing/).

Reported attempts contain 5,947,993 input tokens, including 5,182,976 cached tokens: 87.14%. That confirms reported cache use, not savings caused by this implementation; cache warmth was not isolated against a matched baseline. There were 24 context compactions. Only two checkpoints were saved, through three update calls, so making the tool available did not establish consistent agent adoption or successful recovery. Sixteen verification calls and two verification-list calls likewise do not establish effective reuse.

A later shutdown probe adds a two-second completion deadline. The frozen primary test could accept eventual request timeout as termination. Both observations are retained separately; the failing first native team case also failed this stronger probe. Wall times include setup, target verification and concurrent local QA, so they are not isolated model throughput measurements.

## Changes following the evidence

The subsequent production changes retain backend objects on supported metadata-only edits, preserve shared aliases, close shutdown races and expose shared budget allocation through `work_read`. Agents can inspect the remaining allowance without changing the shared system prefix. The ordinary command tool now directs verification to the fail-fast verification tool.

The malformed-response case prompted a further local reproduction: valid terminal usage could be lost when later tool-argument validation failed. HTTP/OpenAI/DeepSeek and Ollama now expose terminal usage before proposal validation; the backend records it against the failed attempt and keeps retries separate. Missing or partial counters still retain the appropriate reservation. An unsealed stream does not become final usage, and a usage observation never authorizes a tool or declares completion. The actual failed live response was not retained for replay, so its historical unknown usage is unchanged.

The frozen research guard also translated its local refusal into a generic transport error. The final blocked case consequently has an unknown application-ledger row despite zero physical dispatches. The harness now reports an explicit not-dispatched refusal. This correction does not rewrite the original ledger or its conservative accounting.

These changes were tested locally after the comparison. Their live effect has not been measured. The main remaining question is how to turn sufficient evidence into timely completion, including integration checks that need host execution. The next comparison should test budget visibility and concise evidence-based verification against this frozen baseline before raising limits or claiming lower cost. Other providers still need equivalent live coverage; the available live connection here was DeepSeek only.

## Reproduction

`node tooling/research/repository-efficiency.mjs` prints a free plan. `--prepare --revision=cafb29c` validates the regression controls without inference. Live execution additionally requires `--live`, an explicit saved `--connection`, a dated `--rates` file and finite allowances. Use the as-run harness revision to reproduce this exact protocol. `summarize-repository.mjs` adds independent code checks and the stronger shutdown observation. Paid runs are excluded from CI.
