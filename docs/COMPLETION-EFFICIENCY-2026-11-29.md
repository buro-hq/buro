# Completion and repeated-work study, 29 November 2026

This follow-up tests whether the current runtime helps agents turn observed work into a completed repository task within a shared allowance. RTX/model comparisons are a later stage.

## Local changes

Progress observations retain the latest unresolved failures instead of continuing to show an older failure after a later observed success of the same command. Unrelated failures remain visible, and full history is unchanged. A success is still historical evidence; later edits or external state can require another check.

For budgeted work, a tool observation stores a frozen shared-budget snapshot. Its portable request representation includes concise allocation information without an extra `work_read` inference round. Saved raw output is unchanged, identical observations keep their repetition identity, and existing context entries remain appendable. Concurrent participants can consume more after the snapshot. Failure to read this optional planning information cannot discard an already observed tool result.

Editable default instructions ask for a concrete unresolved reason for another read, check or delegation. They recommend recovering existing collaborators, using focused checks and reporting a precise environment blocker. They do not terminate work automatically, change explicit user instructions, require a fixed team or impose a quota-based application rule.

## Comparison protocol

The baseline is `da6fad4`, immediately after the structural refactor. The candidate is an immutable commit containing the changes above. Both runtimes operate on the same frozen Buro source, `cafb29c`, with controlled reintroductions of connection admission and verification fail-fast bugs. These are actual repository modules and tests, rather than independent toy implementations, but the defects are deliberately introduced.

Each task is attempted solo and with one collaborator, once for each arm: eight planned cases. Arm order is counterbalanced between task/mode combinations. There is no seeded conversation history. Thinking is enabled, context is 32,768 tokens, output allowance 4,096 and transport retries are disabled. Per-case limits are 20 shared attempts, USD 0.06 of application allocation and a 180-second execution deadline.

A single physical-request guard covers all arms: at most 160 requests and USD 0.25 allocated at peak rates. Unknown terminal usage retains its reservation. The journal is written before dispatch and updated after reported settlement. This is a conservative configured estimate, not a provider invoice. [Official rates](https://api-docs.deepseek.com/quick_start/pricing/) were checked for the execution day; the dated rate sheet is retained with the report.

Before any inference, protected host checks must pass on the fixed source, fail on each regression, and type checks must pass on the original source. Generated changes remain in isolated workspaces. Independent acceptance requires the target checks, permitted changed paths, types, changed-file lint and an actually completed flow. Collaborator shape and repeated work are reported separately. Wall time includes host verification; execution time is retained separately.

One case per combination is exploratory. Prompt and context changes are evaluated together; this study cannot isolate their individual effects, cache warmth or a universal savings percentage. Earlier 32-attempt results are historical and are not pooled with this matched comparison.

## Results

The comparison has not been run yet. Local corrections and a free preparation check do not establish a live efficiency improvement.
