# Core checkpoint · 30 November 2026

This checkpoint freezes the current runtime behavior before further model experiments or workflow additions. It is a development baseline, not a claim that autonomous coding or local models are generally reliable.

Runtime baseline: [`93f581a`](https://github.com/buro-hq/buro/commit/93f581a), “Stabilize run evidence and configurable session limits”. Documentation and landing work follow separately.

## Stable responsibilities

The portable `agent/` SDK owns provider contracts and transports. Server features under `modules/` own application state, sessions, tools, isolated workspaces and results. `shared/contracts` owns public data shapes, and the UI, CLI and automation use the same APIs. Dependencies and public entry points are described in [STRUCTURE](STRUCTURE.md).

Models, tools, command/workspace adapters and publishers are selected through composition and configuration. Agent profiles are editable application data. There are no runtime branches for a planner name, MiMo, parameter count, RTX hardware or a personal percentage-of-budget rule.

## Behavior retained

| Contract                      | Current behavior                                                                                                                     | Coverage                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| Isolated results              | Git worktree baseline; inspection and explicit application remain separate                                                           | `modules-results`, `run-checkpoints`        |
| Stop and retry                | Host checkpoints preserve changed files, command outcomes, unknown actions and separately marked agent claims; no inference required | `run-checkpoints`, `work-continuity`        |
| Portable history              | Compact active retry checkpoint; inherited history paging and interrupted exchange repair preserve the boundary                      | `modules-execution`, `agent-efficiency`     |
| Tool scope                    | Advertised and executable tools honor scope and read-only access, including native callbacks                                         | `modules-execution`, `action-cases`         |
| Command evidence              | Interruption is not success; optional receipt/cache failure does not erase an observed result                                        | `tool-evidence-failures`                    |
| Verification                  | Bash `pipefail`/`errexit`; reusable successful checks require matching captured code/environment and explicit reuse                  | `work-continuity`, `tool-evidence-failures` |
| Ordinary shell                | Remains available; status describes the whole shell and warns about tail/echo masking the checker                                    | `action-cases`                              |
| Optional review               | Disabled by default; one editable participant; caps unset unless configured; limited review is not complete success                  | `run-review`                                |
| Optional invocation allowance | `maxRequests` limits one invocation; `reportRequests` reserves tool-free requests inside it; validation precedes mutation            | `modules-execution`                         |
| Agent profiles                | Compact catalog; instructions load for an explicit `agentId`; no mandatory role or planning phase                                    | `modules-execution`                         |
| UI                            | Checkpoint observations and limitations remain distinct from the model answer and review                                             | browser `modules-ui`                        |

Shared configured work budgets still cover collaborators, review and retries. Omitted limits do not create implicit caps. Existing saved settings and instructions are not overwritten by revised defaults. Historical verification does not certify a new workspace.

## Validation

On 30 November 2026: 257 unit/integration tests passed, four browser/launcher scenarios passed, nine formatter regression tests passed, and lint, formatting, TypeScript and production build passed. Browser tests require local listening sockets; the initial sandbox-only launch was blocked by the OS, and the complete rerun with localhost access passed.

These deterministic runtime checks make no paid model requests and do not establish reasoning quality. The latest accepted live control used DeepSeek Flash on an unchanged runtime; its [separate report](DEEPSEEK-FLASH-CONTROL-2026-11-30.md) records the task and limitations.

## Next iteration

Keep this baseline until a concrete task demonstrates a runtime defect. Fix defects at their owning boundary with a focused regression; do not add a role, provider branch or orchestration phase to compensate for one model's answer. Prefer an editable participant or explicit option when experimenting with workflow. Keep task correctness, new-test quality, command evidence, report accuracy and cost as separate observations.

The immediate product work is documentation and the existing GitHub Pages landing page. Large-task autonomy, reliable planning teams and general cost savings remain research questions. RTX runs are stopped; hardware availability is not required for this checkpoint.
