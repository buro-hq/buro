# A coding task from a short description

DeepSeek Flash corrected lookalike-host classification in a disposable copy of [basic-context-resolver](https://github.com/redzumi/basic-context-resolver). It changed four source/test files in 106.114 seconds and 31 physical requests. Independent acceptance passed: 47 tests, 30 behavior cases, lint, types and build. No returned code was manually corrected. The patch was reviewed and applied through Buro to the copy; the original project was unchanged.

The dated estimate is **$0.019825 off-peak**, or $0.039650 at the conservative peak rates recorded in the ledger. All attempts have reported usage. [Structured evidence](assets/research/brief-task-pilot-2026-11-30.json) records the task, usage, limits and environment caveats.

## What the model received

> Fix false website classification for lookalike domains such as notslack.com and github.com.evil.test. Real service domains and their subdomains must keep working across chat, email, document and issue modes. Add regression tests and run the project's existing checks; avoid unrelated changes.

No file paths, implementation algorithm, new function interface or test cases were supplied in that description. A separate operating note identified the preinstalled dependencies and restricted work to the disposable checkout, without installs, network, commits or collaborators. There was no separate research run or saved project context for this project.

The model used the official Flash transport, thinking, 32K context, an 8192-token output allowance and zero transport retries. Automatic model review was disabled.

## Returned changes and checks

The patch adds a shared hostname normalizer and exact-or-dot-boundary matcher, then uses them in chat, email, document and issue classification. The model updated the existing helper and mode tests. Dependencies, manifests and unrelated modules did not change.

The original checkout passed 40 tests but failed the independent lookalike-domain cases. The returned checkout passed 47 tests and all 30 independent cases, including legitimate subdomains, misleading prefixes/suffixes and preserved desktop/title behavior. A deliberately broken matcher caused assertion failures in the new tests. The accepted code was restored byte-for-byte after that control. Lint, typecheck and build passed independently.

The model correctly disclosed that plain `npm test` hit an unrelated ancestor Buro Vite config in this nested research workspace. It ran Vitest with an explicit temporary config instead. The first host acceptance attempt also failed because its config loader tried to write outside the sandbox; that unsuccessful report was retained locally. Corrected host acceptance used the same default config copied into writable TMPDIR for both baseline and candidate. No project test config was changed, and no sandbox permission was relaxed.

## Budget input defect

The intended launch limit was $0.50 and 40 requests. The actual run retained only the request limit: Mantine NumberInput returned `0.50` as a string, and the UI discarded it. This trial therefore did **not** have an enforced runtime dollar ceiling. Spend remained below the intended amount, confirmed after completion; it would be inaccurate to describe that as dollar-budget enforcement.

The editor now retains the field's raw input while editing and converts valid numeric strings into the numeric API value. A browser regression types `0.50`, saves it as `0.5`, clears it and checks persistence. No budget defaults changed.

## What to conclude

The model located the relevant code and tests from a short behavior description, implemented the fix and disclosed its test-environment workaround. This supports delegating a bounded repository task without supplying an implementation plan. It does not establish a general success rate, and the different project/task means it is not an A/B comparison with the detailed SRT pilot.

Run timing excludes checkout preparation, UI work, independent host checks and human review. Prices were checked on 30 November 2026 against the [official rate card](https://api-docs.deepseek.com/quick_start/pricing); the requests occurred outside its peak windows. Estimates are not provider invoices. Raw local evidence is under the ignored `artifacts/brief-pilot-2026-11-30-1` directory.
