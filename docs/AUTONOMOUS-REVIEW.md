# Autonomous team review

An enabled review cycle gives an implementation an independent check even when its executor worked alone. It uses the same sessions, backends and tools as ordinary work.

## Flow

1. The executor completes its task turn and its remaining helpers are joined.
2. Every configured participant starts a fresh session against the same task and actual workspace. The executor's summary is explicitly a claim to verify, not evidence.
3. Reviewers inspect the code and run appropriate checks. Their focus, model and optional tool selection come from configuration.
4. Each session returns a structured summary and actionable findings. Tool execution still uses the backend's native protocol; the review report is domain data, not a substitute function-calling adapter.
5. Findings return automatically to the original executor, which checks them, makes corrections and verifies the work.
6. Fresh review sessions inspect the revision. The cycle ends when the team returns no actionable findings, the run is canceled or a configured round limit is reached.

Participants run sequentially. This keeps checks in the shared workspace from racing and works with endpoints whose inference capacity is one. Reviewer sessions may use ordinary helpers through their inherited tool scope.

## Configuration

Settings contains a `review` object. `runs.start` and `runs.retry` accept a `review` override in their ordinary `options`. There are only application defaults and explicit run overrides.

```json
{
  "review": {
    "enabled": true,
    "maxRounds": null,
    "maxInspectionTurns": null,
    "maxReportTurns": null,
    "participants": [
      {
        "name": "Correctness and verification",
        "instructions": "Check behavior and independently run appropriate repository tests.",
        "modelId": null
      },
      {
        "name": "Architecture and simplicity",
        "instructions": "Inspect boundaries, coupling and unnecessary complexity against the task."
      }
    ]
  }
}
```

Names are labels. The implementation does not branch on them. Add, remove or rewrite participants as needed. An omitted/null model uses the executor's current model; its normal thinking and sampling settings apply. A participant's optional `tools` list can narrow the run's available tools, never grant tools outside an explicit run scope.

Omitted/null `maxRounds` means no fixed round count. A positive value is an explicit limit on review rounds. If findings remain on the last round, the executor still receives them and can correct the code; the result is marked `limited`, rather than claiming a final clean review.

`maxInspectionTurns` and `maxReportTurns` independently limit each reviewer's inspection and reporting invocation per round. Omitted/null values add no local cap. A limited inspection can still return a tool-free report, explicitly marked as limited coverage. A configured shared work budget also covers reporting and transport retries.

The shipped setting is disabled and includes one editable participant. All three caps default to `null`. The two-participant configuration above is an example; saved user settings and explicit numeric caps are preserved.

## UI and evidence

Settings exposes the team editor, models, focus instructions and optional round, inspection and reporting limits. Goal run options can inherit, enable or disable review and override the team. The run detail has an Automatic review tab with each session's findings, observed commands and a link to its conversation.

`Run.review` stores the configuration snapshot, cycle status and reports. Actual command observations are collected from the reviewer and its descendant sessions independently of tool names. Verification observations include the captured tree and distinguish explicit reuse from a fresh command. Reviewers may fix confirmed issues within the original scope when write access permits, and must check the resulting files after changes. They remain separate from the model's own summary. A successful command is not automatically labeled a passing test: reviewers must interpret it against the task.

Review sessions inherit workspace access. They may correct confirmed defects within the task when write access permits. Read-only runs stay read-only; findings are reported without claiming corrections. The final reporting invocation has no tools, receives observed command evidence and explicitly states the actual inspection access.

## Failures and limits

A failed, malformed or limited review remains visible and prevents the whole run from being marked fully completed. It does not erase the executor's files and result or become an approval to publish them. If implementation does not finish, pending review is skipped. Cancellation joins active sessions and preserves files. Startup recovery marks unfinished review state interrupted and does not replay tool effects.

The cycle does not add an accepted-commit requirement, minimum score, model allowlist or a permission to apply changes. Independent model opinions and green checks are evidence with limits, not a guarantee of correctness. Normal result inspection and application remain available.

## Validation

Integration tests exercise real session/tool execution, file corrections, another independent review round, model selection, tool-scope narrowing, run overrides, cancellation, failure reporting, read-only work, optional round limits and recovery. The browser test edits and saves a team, enables review for a run and opens its completed reports.

The [real RTX snapshot](assets/architecture/autonomous-review-validation.json) records Qwen 35B with thinking, a 16,384-token context and a 4,096-token response allowance. One executor and two independent reviewers completed in 143.9 seconds over 18 model requests. Both reviewers ran repository checks, and the parent verified empty, ordinary, negative and fractional inputs plus immutability. The first review round found no actionable issues, so this native-model run did not exercise a correction round. Automatic corrections and repeated review were verified by integration tests using controlled model responses with real files and tools.

This small runtime validation is separate from the original Qwen/Flint UI migration comparison, which used the pre-feature code revision. It confirms integration, not general coding quality or production readiness.

The subsequent [real repository task](AUTONOMOUS-REVIEW-REAL-TASK-2026-11-25.md) completed with two independent reviewers in 40m 56s. Both returned no findings and made no corrections, while missing a requested component-file split. One summary incorrectly claimed that a timed-out test command passed. The report separates model statements, command receipts and the parent's final verification; this case does not establish a quality gain from review.

The [matched Qwen / DeepSeek Flash / Pro comparison](CLOUD-LOCAL-REVIEW-COMPARISON-2026-11-25.md) repeats that task on the repaired fixture revision. Every raw result passed 130 host tests and 22 browser behavior cases; no team made source corrections. The report compares time, native token usage, cache charges, observed balance changes, code excerpts and actual team actions without changing production provider or review settings.
