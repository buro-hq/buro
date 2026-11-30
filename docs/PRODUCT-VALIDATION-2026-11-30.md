# Product validation · 30 November 2026

Buro completed three original synthetic tasks through DeepSeek Flash. Independent source and check acceptance passed for all three, without manual candidate corrections. The native Codex connection passed two tasks, then refused the storefront task before attempting a host tool. One followup after clarifying the native/host tool boundary passed the same storefront acceptance. The refusal remains part of the results.

Flash usage for the batch implies **$0.01878 at the applicable off-peak rates**, or **$0.03756 using the conservative peak rates stored in Buro's ledger**. These are dated estimates from reported usage, not an observed provider invoice. Native subscription cost is unknown. This small batch fits comfortably within the user's stated $7 budget; this does not estimate the price of larger future tasks.

[Structured evidence](assets/research/product-validation-2026-11-30.json) separates source, checks, report accuracy, usage, unknowns and the diagnostic followup.

## Why these tasks

Official examples suggest task categories, not comparable performance results:

| Source                                                                                          | Workflow pattern reviewed                                                          | Use in this suite                                                     |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Cursor: finding and fixing bugs](https://cursor.com/learn/finding-fixing-bugs)                 | Reproduce a defect and use runtime evidence while correcting it                    | Combined search/filter/pagination bug                                 |
| [Claude Code: common workflows](https://code.claude.com/docs/en/common-workflows)               | Understand unfamiliar code, fix bugs, refactor and work with tests                 | Repository documentation, scoped implementation and regression checks |
| [OpenHands: tutorial library](https://docs.openhands.dev/openhands/usage/get-started/tutorials) | Small application changes, feature additions with tests and reproducible bug fixes | Notes export and a compact storefront feature                         |
| [OpenAI: how teams use Codex](https://openai.com/business/learn/how-openai-uses-codex/)         | Code understanding, testing and engineering changes                                | Changes spanning API and UI with independent acceptance               |

The projects use familiar product patterns: GitHub Issues/Linear-style issue listing, Notion-style notes export, and Shopify-style catalog browsing. Their source is original, dependency-free and deliberately small. These are not clones of those products, their real codebases, official competitor benchmarks or measurements of Cursor, Claude Code or OpenHands. Native Codex was measured **inside Buro**, not as standalone Codex CLI.

## Projects and acceptance

| Project    | Task                                                                                                                       | Independent acceptance                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Issueboard | Fix case-insensitive query + status AND filtering, total-before-pagination and zero-limit behavior                         | Twelve behavior cases, frozen-input checks, existing/new tests and syntax                   |
| Notebox    | Add CSV and CLI export while preserving exact JSON behavior; quote Unicode/multiline cells and neutralize formula prefixes | Eight CSV/JSON/CLI properties, existing/new unittest suite and syntax                       |
| PocketShop | Add title/category search, stock filtering and accessible browser controls across API/UI                                   | Eight catalog cases, four API cases, nine browser assertions, existing/new tests and syntax |

New regression tests must pass on the candidate and fail with the original implementation restored. The host restores candidate bytes afterward; it does not repair model code. Ordinary visible baseline tests pass before the task, so passing those unchanged is insufficient. Scope, final answers and actual check receipts are evaluated separately.

The browser oracle supplies a mocked documented API and exercises the real candidate HTML/JS. Candidate API behavior is independently checked in a separate process. This is **not an integrated deployed HTTP/browser test**. Both successful storefront agents correctly reported that their own UI tests used stubs rather than claiming a real browser run; the host added browser coverage afterward.

## Observed results

| Task                     | Flash                         | Native Codex, original runtime                             | New tests, Flash / native |
| ------------------------ | ----------------------------- | ---------------------------------------------------------- | ------------------------- |
| Issue search             | Source/checks accepted, 26.4s | Source/checks accepted, 68.9s                              | 13 / 8                    |
| CSV export               | Source/checks accepted, 39.4s | Source/checks accepted, 79.6s                              | 21 / 8                    |
| Catalog API + UI         | Source/checks accepted, 84.4s | Refused without host-tool use, 18.1s; no changes           | 13 / 0                    |
| Catalog, native followup | Not repeated                  | Source/checks accepted, 189.5s, after access clarification | Not repeated / 8          |

Run times stop when Buro returns. Setup plus automatic host acceptance took 27.1s, 40.3s and 87.1s for the three Flash tasks, totaling 154.5s. These intervals come from saved timestamps; human report-audit time was not separately measured.

One trial per baseline profile/task and one explicitly separate followup provide operational examples, not a general reliability percentage or model ranking. More tests do not automatically mean stronger coverage. Some development checks overlapped trials; timings are not idle-machine throughput measurements.

The paired baseline used archived runtime `7450440`. The followup used `f2d638c`, whose only production change was the native access explanation. Both use the same version-1 fixture bytes, task and independent checks. Flash uses thinking, a 32K context, 8192 output tokens and zero retries. Native uses the installed `gpt-6.1-sol` profile with high reasoning effort. Buro's portable context setting does not bound the native client's internal execution.

Flash reported 29 physical HTTP requests. Native recorded one host turn per task; each can contain multiple internal generations. These request counts and native aggregate input tokens are not directly comparable. No planner or model reviewer was enabled. No original user project or saved connection was changed, and RTX was not contacted.

## Report accuracy and interventions

Changed paths, observed tests and limitations were materially accurate in the accepted deliveries. Flash's CSV answer contains one minor code-shorthand error: it describes membership in a string while the actual implementation uses a tuple. The actual code preserves safe whitespace cells correctly. The audit records report acceptance and stricter code-example fidelity separately; the shorthand should not be copied as exact source.

The initial native storefront answer correctly said it made no changes and ran no checks, but its session-wide permission blocker was unsupported. The native permission profile deliberately restricts built-in filesystem, shell and network operations; advertised Buro tools execute through the host under their own enforced scope. The model did not try one of those tools. Two earlier native tasks on the same boundary had already used them successfully.

The adapter now explains that distinction and asks for blockers based on missing advertised capabilities or observed host-tool errors. Permissions, tool dispatch and the model/task selection are unchanged. Twenty-two existing backend/reuse tests pass. The followup used host tools and passed source, API, browser and regression acceptance. One successful followup is not proof of universal recovery or isolated model causality.

Human candidate-code corrections: **zero**. Runtime workflow clarifications: **one**. The native storefront's failed and successful model runs together took 207.6 seconds; the elapsed interval including diagnosis and other work is recorded separately. Human engineering time was not independently timed. The failed attempt is included rather than replaced by the successful followup.

## Cost and reuse

| Observation                                 |    Flash batch |
| ------------------------------------------- | -------------: |
| Reported input                              | 304,314 tokens |
| Reported cached input                       | 277,376 tokens |
| Reported output                             |  23,178 tokens |
| Unknown usage attempts                      |              0 |
| Sum of task wall times                      |         150.3s |
| Conservative peak estimate in the ledger    |      $0.037559 |
| Derived applicable off-peak estimate        |      $0.018780 |
| Derived cost per source/check-accepted task |      $0.006260 |

The [official rate card](https://api-docs.deepseek.com/quick_start/pricing), checked on this date, lists Flash peak input/cache-hit/output rates of $0.30/$0.006/$1.20 per million tokens; off-peak rates are half. All recorded Flash requests occurred outside the stated peak windows, so the off-peak estimate does not depend on holiday exceptions. Ledger snapshots retain the conservative peak rates; the lower estimate is a separate calculation and does not rewrite historical records.

About 91% of reported input was cached. Output still accounts for about 74% of the off-peak estimate in this batch. This suggests measuring unnecessary output and repeated explanation before adding more context restrictions. It does not establish general cost savings, and no new output cap was added to production defaults. Native usage is reported, but a subscription allowance is not converted into a fabricated API bill.

The batch had explicit $0.50 per-task Flash admission caps and explicit task deadlines/request allowances, totaling at most $1.50 across the three cases. These are experiment settings, not Buro defaults. Future Flash runs require a verified dated rate file; native runs require an explicit supported model ID. Missing rates remain unknown rather than zero.

## First-run validation and fixes

A separate clone at `7450440` ran ordinary `npm ci` without existing settings or credentials. The actual launcher, authenticated UI and CLI connected to a fresh service, showed the empty model state, persisted a connected project and released ownership on shutdown. The launcher test passed before and after the dependency correction.

The first install exposed one high and one low npm advisory. Vite was updated from 7.3.2 to 7.3.8 and esbuild from 0.27.7 to 0.28.2 within Vite's supported dependency range. A second clean `npm ci` reported zero vulnerabilities. The dependency patch uses no overrides or forced major upgrade. Runtime tests, build and browser flows pass with the corrected versions.

A real accepted result was then opened in the UI: usage, saved observations and the diff were visible; the source remained unchanged until **Apply changes to project** was clicked. Only the owned synthetic Issueboard source received the patch. This inspection/application dispatched no inference.

The walkthrough exposed two UI issues: Stop remained visible after completion, and an expanded next-attempt budget displaced the result. Stop now appears only while running. Completed-run budget controls start collapsed and remain editable; effective limits are unchanged. Browser checks cover expanding/editing the budget and continuing saved work.

Long answers still render as plain text. That is a remaining presentation limitation, not a reason to add another orchestration phase. Clean onboarding with a real user-entered provider credential was not independently screen-recorded: launcher/UI/CLI, live provider execution and result application were validated as separate parts of the workflow.

## Reproduce

The measured fixture version is [pinned at d3e0ee9](https://github.com/buro-hq/buro/blob/d3e0ee9/scripts/fixtures/product-tasks.json). Current version 2 removes an unused invalid start script from the library-only Issueboard package; acceptance contracts are unchanged. The recorded module task never required that launcher. Prepared studies save their fixture, runtime, harness identity and independent controls; later fixture edits do not silently alter a prepared comparison.

```sh
node tooling/research/product-validation.mjs prepare --output=artifacts/product-check
node tooling/research/product-validation.mjs summary --output=artifacts/product-check
```

Preparation runs local red/green controls and a browser; it makes no inference requests. It needs the normal Buro dependencies, installed Chromium and permission to use the OS command sandbox.

The following commands **call the selected provider**. Add the saved Flash connection first; use `--connection=ID` when its ID differs. Verify current prices and update the rate file's date before a later-day trial. Native uses the existing installed client/login and requires a model that client supports.

```sh
node tooling/research/product-validation.mjs run --profile=flash --case=issueboard --rates=scripts/fixtures/product-rates-2026-11-30.json --output=artifacts/product-check
node tooling/research/product-validation.mjs run --profile=native --model=YOUR_MODEL_ID --case=issueboard --output=artifacts/product-check
```

Use `--fixture=PATH` with `prepare` to select an archived fixture. A prepared source changed by explicit UI application requires a new output directory before another live comparison. Existing case results are not overwritten or silently rerun. All raw trials, private study state and screenshots remain under ignored `artifacts/product-validation-2026-11-30`; sanitized public evidence is linked above.

## What this supports next

Bounded repairs, stdlib CLI features and small API/UI changes are useful starting points for Buro with independent checks. Both profiles used explicit task contracts and documented project commands. The native adapter's access explanation needed correction; adding a planner would not address that specific problem. The next meaningful expansion is a larger repository copy with realistic dependencies and an integrated browser/API check. These small fixtures do not establish large-feature autonomy, useful teams or broad superiority over established tools.
