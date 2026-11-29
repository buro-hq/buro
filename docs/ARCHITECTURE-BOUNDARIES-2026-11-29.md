# Architecture boundary corrections, 29 November 2026

These corrections address the reproduced configuration, admission, evidence, cancellation and accounting issues found at revision `93241a6`. They apply to application composition and ordinary sessions. They do not introduce a provider router, mandatory team workflow or a reviewer approval gate.

## Model connections

`ModelCatalog` applies host-owned `ModelAdmission` to every saved connection, including extension transports. A connection's gate survives backend replacement, and an explicitly shared resource gate covers built-in and extension backends together. Draft discovery and rejected saves cannot update active limits. Aliases preserve the underlying backend's resource ownership for retirement and shutdown.

Transport factories construct protocol adapters. They no longer own the application's concurrency policy. An extension can declare `defaultCapacity`, `optionsSchema` and a `normalize` method. Its normalization validates public `configuration.options` and materializes effective defaults before construction, persistence and compatibility comparison. The UI displays declared boolean settings or a JSON editor for other option shapes. The API rejects unknown root fields instead of silently losing settings. Credentials remain separate from public options.

The native transport migrates persisted root reuse flags to `options.processReuse` and `options.threadReuse`. Its unused HTTP endpoint field is removed during normalization. Saving the editor's explicit defaults or renaming a native connection therefore retains its backend and compatible revision. Native reuse settings remain native-specific; HTTP providers also benefit from host admission and metadata stability.

## Command evidence and review

Command tools return a shared `CommandObservation` containing the actual command, exit code and failure status. Verification also records the verification ID, captured tree, reuse flag and whether the check left the captured state unchanged. Review consumes this evidence independently of tool names, including checks requested by a saved verification ID. Progress summaries retain these observations, and the review UI distinguishes reused results from newly executed commands.

A reviewer may correct confirmed issues within the original task scope when the invocation grants writes. Its instructions require reporting those changes and checking the resulting files. Earlier successful commands remain historical evidence, rather than proof of a tree edited afterward. Read-only run access and explicit tool scopes still apply.

## Snapshot cancellation

Git captures use an owned abort signal and a default 30-second deadline. The local Git adapter waits for child-process close, including on cancellation, before snapshot cleanup removes its private index. Command verification, session evidence, workspace snapshots and publication propagate their caller's signal where available.

Shared workspace evidence tracks individual readers. Canceling one reader leaves a capture in use by another reader running; canceling its final reader aborts and joins the capture. Writes invalidate older evidence. Session shutdown drains pending captures. An interruption after tool execution still persists the observed tool result, even if the following evidence capture is canceled.

## Incremental usage view

Persisted attempts remain the accounting authority. On first use, the service rebuilds per-run and work-wide totals from their durable records. Successfully saved reservations and settlements then update those totals incrementally; a failed durable write cannot change admission. A new run refreshes indexed budget-root membership, while warm admission and summaries do not reread older attempts or enumerate unrelated runs.

Unknown attempts retain their reservations. Frozen prices are preserved. Previously unmetered session usage is recorded when that session first enters the ledger, including a denied admission, so a restart cannot turn unknown prior spend into new allowance.

The controlled read-count regression seeds one historical attempt, then performs 120 or 240 reservation/settlement cycles with a summary after every cycle. Both cases read the historical row once and query membership once before a new sibling joins. A fresh service rebuilds equivalent totals, allowing ordinary floating-point tolerance for estimated dollars. These are storage-read measurements, not a measured provider speedup or a paid-token saving.

## Validation and remaining work

Regression coverage includes mixed built-in/extension resource limits, extension option validation, persisted native migration, explicit UI defaults, shared-reader cancellation, cancellation before and after tool execution, actual Git child termination, sibling membership, restart accounting and failed durable writes. The browser workflow edits a native connection without starting inference and checks that the same backend remains registered.

Validation completed with 200 passing application tests, all three browser scenarios, lint/format/type checks and the production build. These checks use controlled responses and real local files/processes; no paid inference was launched.

The subsequent [structure and ownership migration](STRUCTURE.md) completes the public entries, shared API boundary, FSD organization, session-service extraction and configurable command/workspace adapters. This correction does not establish a model quality ranking or a universal savings percentage. No paid inference is needed for its boundary regressions.
