# Subtitle export in a real Electron project

DeepSeek Flash added single-session SubRip export to a disposable copy of [Gimme Transcript](https://github.com/redzumi/gimme-transcript) at `9ae3c1b`. The implementation changed seven files, added nine tests and passed independent code and behavior checks. The patch was reviewed and applied through Buro's interface to the copy. The original project was unchanged.

Implementation took **118.854 seconds and 26 physical requests**. A separate read-only research run took 37.201 seconds and seven requests. Together they imply **$0.029385 at the applicable off-peak prices**, or $0.058770 at the conservative peak rates recorded in Buro's ledger. These are dated estimates from reported tokens, not an invoice.

[Structured evidence](assets/research/real-project-pilot-2026-11-30.json) · [Returned patch (JSON)](assets/research/subtitle-export-2026-11-30.json) · [Website screenshots](https://burohq.dev/#interface)

## Task and setup

The requested feature adds SRT beside Markdown and plain text in the existing session export menu. It includes cue numbering, millisecond timestamps and hour carries, skipped invalid/empty cues, normalized text, typed save-dialog IPC and UTF-8 file writing. Merged export and clipboard copying stay outside the change.

The task supplied these behavior requirements, the public `buildSrt` formatter interface, existing baseline failures and instructions for copying installed dependencies into the worktree. No dependencies, manifests, test configuration or unrelated source files could change. The complete patch includes the tests and documentation.

The project copy came from a clean committed revision, with its own Git repository and copied dependencies. Private/untracked source data was not copied. Buro used a separate local state directory and a copy of the saved official Flash connection. The original connection was not edited. The model used thinking, 32K context, an 8192-token output allowance, zero transport retries and no collaborators or automatic model review. The explicit experiment limits were $0.15 / 12 requests for research and $0.75 / 60 requests for implementation; these are not application defaults.

Before inference, the real launcher exposed a Vite discovery bug: HTML in nested project copies caused an unrelated Mantine/React dependency tree to be bundled into Buro. Restricting discovery to the application's `index.html` corrected startup. This changed development-server configuration, not model/session execution policy.

## Research and delivery

Research was launched through **Research project** with read-only access. It found the export builders, IPC type/handler locations, current SRT scope and Vitest's main-process-only discovery pattern. It changed no files and correctly distinguished the host's baseline results from checks it had run itself.

The host corrected an inaccurate explanation of npm argument forwarding before saving the notes through **Save as project context**. Implementation then started as an ordinary goal through the UI. No implementation code was edited by the host. UI automation selectors and run selection were corrected during the workflow; no extra paid runs were started.

| Phase              | Run time | Physical requests | Peak-rate estimate | Off-peak estimate |
| ------------------ | -------: | ----------------: | -----------------: | ----------------: |
| Read-only research |  37.201s |                 7 |          $0.013509 |         $0.006755 |
| Implementation     | 118.854s |                26 |          $0.045261 |         $0.022630 |
| Sum                | 156.055s |                33 |          $0.058770 |         $0.029385 |

Run time ends when Buro returns. Independent host checks, project preparation, UI debugging and human review are excluded. The sum above is not end-to-end wall time. Normal development activity overlapped this trial.

## Independent checks

The unchanged baseline passed 98 tests, typechecking and build. Lint had warnings only. `npm run check` already stopped on formatting in `eslint.config.mjs`, `scripts/build-whisper.mjs` and `src/main/whisper/binary.ts`.

The returned code passed:

- 107 tests across 18 files, including the nine new formatter tests.
- Twelve separate formatter cases for layout, rounding, minute/hour carries, long hours, invalid intervals, numbering, order, Unicode, literal text, normalization and immutable input.
- A negative control: the new tests failed when the formatter was temporarily replaced with one returning an empty string. The original model code was restored byte-for-byte afterward.
- Lint, typechecking, build and formatting of all changed files.
- Six Electron checks: SRT menu item, actual subtitle file contents, save-dialog options, cancellation without a file, unchanged Markdown export and unchanged TXT export.

Electron used a seeded session in a separate `userData` directory. UI, preload/main IPC and UTF-8 file writing executed for real. OS media-permission responses and the native save-dialog response were stubbed; the native dialog's actual on-screen operation and media permissions were not tested. The dialog's filter, extension and suggested filename were captured. No audio, model download or transcription was needed.

The full check remains red on the baseline formatting problems. Inside Buro's command sandbox, Prettier also tries to read the protected `.npmrc` and receives a permission error. No permission was relaxed. Running the host's full check reproduced the same three baseline formatting warnings; the individual lint, typecheck and build checks passed.

## Answer accuracy and cost

The final answer correctly listed the seven changed files, nine new tests and observed checks. It disclosed that the agent had not launched Electron. It also attributed a sandbox-visible `.npmrc` status to environment setup. Host Git inspection showed no `.npmrc` change; the causal explanation was not established. The report is materially accurate with that caveat, rather than a strict pass on every claim.

Prices were checked on 30 November 2026 against the [official rate card](https://api-docs.deepseek.com/quick_start/pricing). Peak input/cache-hit/output rates were $0.30/$0.006/$1.20 per million tokens, with off-peak prices half of those. All recorded requests occurred outside the published peak windows. All 33 attempts completed with known usage. The screenshots show the configured peak-rate ledger; the lower estimate above includes research and implementation and is calculated separately.

## What this establishes

Buro delivered a bounded feature across an existing Electron UI, IPC types, a main-process handler, tests and documentation. The workflow included research, saved project context, an isolated implementation, independent checks, diff review and explicit application.

This was one well-specified task on one checkout. It does not establish general medium-task reliability or an advantage over another tool. Research required review, baseline failures needed interpretation, and independent acceptance was still necessary. There was no trial without research, so this result does not measure its causal benefit. The original project received no patch or commit.

The screenshots were captured from this saved run after adding Markdown presentation to Buro. That later UI change did not rerun or alter the model's implementation.
