# Buro

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/logo-light.svg">
  <img src="branding/logo.svg" alt="Buro" width="240">
</picture>

Buro is a local workspace for coding agents. Connect a repository and a model, describe a task, then inspect the changes, conversations and actual command outcomes before applying the result.

[Website](https://burohq.dev) · [Architecture](ARCHITECTURE.md) · [Model connections](docs/MODELS.md) · [Recorded evaluations](docs/EVALUATION.md)

## Why Buro

- **Keep attempts separate.** Each run gets a Git worktree. Existing source changes become its baseline and are excluded from the result patch. Applying a patch, previewing and publishing a draft PR are explicit, independent actions.
- **Choose the inference.** Connect OpenAI compatible APIs, Ollama, DeepSeek or the installed Codex CLI. A session can change models for its next request while retaining portable history. Native Codex can use its existing login.
- **Read formatted answers.** Agent replies, results, goal descriptions and Markdown materials support headings, tables, lists and code blocks. Results and replies can show their original source; code blocks have a copy action. Tool outputs and patches retain their literal text.
- **Inspect evidence.** See changed files, observed command outcomes, unknown actions and the agent's answer separately. A successful shell tail is not proof that a test passed.
- **Continue saved work.** Stopped attempts retain files and a host-generated checkpoint without another model request. A retry uses a compact view; full inherited history remains available on demand.
- **Use the team when useful.** Editable participants, collaboration and independent review are optional. There is no mandatory planner or fixed sequence of roles. Shared budgets and per-invocation limits are explicit options, unset by default.

Buro supplies the workspace and workflow; a model supplies the reasoning. It does not make every model reliable, guarantee completion or establish that a team is cheaper than one agent. It is currently an early local developer tool.

## Run locally

You need **Node.js 24+, npm and Git**, on **macOS or Linux**. Commands use macOS `sandbox-exec` or Linux `bubblewrap`. A model server can run on another machine, including Windows with Ollama; the Buro host and its command tools run on macOS/Linux.

```sh
git clone https://github.com/buro-hq/buro.git
cd buro
npm ci
npm start
```

The launcher starts the service and interface and opens an authenticated browser tab. Its temporary credential is removed from the address bar. Ctrl+C stops the service, model work and previews.

1. Connect a directory in **Projects**. Starting a run requires a Git repository with at least one commit.
2. Add a connection in **Models**. Discover available models or enter an ID and save it.
3. Create a goal and start an attempt. Choose a model and optional instructions or limits.
4. Follow sessions in **Office** or **Runs**. Each run has a compact summary and separate Result, Changes and Checks tabs. Inspect the diff and recorded checks, then apply the changes when ready.

After connecting a project, **Research project** can start an explicit read-only goal. Review the result and choose **Save as project context** to retain useful findings as project materials. Findings describe their recorded checkout and can become stale.

Application data and API keys live in the private `.buro` directory by default, excluded from Git. Local storage does not make cloud inference offline: selected providers receive the context sent to them. Keys are absent from model selectors and notifications. See [connections, usage and budget semantics](docs/MODELS.md).

## What has actually worked

These are individual recorded trials on isolated project copies, not a general success rate or model ranking.

A [real-project pilot](docs/REAL-PROJECT-PILOT-2026-11-30.md) added SRT export to a copy of Gimme Transcript: seven changed files, nine new tests, 107 total tests and independent Electron checks passed. Implementation took 118.9 seconds; research plus implementation cost an estimated $0.0294 at the applicable dated off-peak rates. The original project was unchanged.

The [product validation](docs/PRODUCT-VALIDATION-2026-11-30.md) covers original issue-tracker, notes-export and storefront tasks: Flash source/check acceptance passed all three in 26–84 seconds, with an estimated $0.0188 for the batch at applicable dated rates. Native Codex passed two initially; a separate storefront followup passed after clarifying host-tool access. The report retains the initial refusal, pricing boundaries and report-fidelity caveat. It also records clean installation, UI inspection and explicit patch application.

| Task                                    | Observed result                                                                                             | Limits                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Python link-checker fix, DeepSeek Flash | 41.6 seconds, 10 requests; source fix, 7 new tests, 10 independent behavior cases and final report accepted | One trial; 8192 output-token allowance; broader conversion tests not run                                            |
| TypeScript domain matching, MiMo        | 75.4 seconds, 14 requests; source fix, 46 tests, 17 independent cases, lint, types and build pass           | Final answer added a nonexistent `.trim()` to its code example; strict report acceptance failed                     |
| Same Python task, MiMo                  | Correct source behavior on 10 independent cases                                                             | New tests had failures and errors; interrupted at 180.1 seconds without a final answer; 2048 output-token allowance |

The Flash/MiMo Python tasks share a source baseline and acceptance checks, but **different output allowances prevent a model-only A/B conclusion**. No general speed multiplier or monetary saving is claimed. Start with bounded fixes and concrete checks; large autonomous features and reliable planner-led teams remain unestablished. Read the [evaluation index](docs/EVALUATION.md) for methodology and the broader model screen.

## How it fits

Buro is useful when you want local run history, explicit patch application, observed checks and configurable model connections in one interface. Cursor and Codex also offer isolated worktrees; Claude Code also supports subagents. Those features alone are not unique to Buro. Choose an editor-native assistant when working directly in the editor is the priority, a terminal agent for a terminal-first workflow, or Buro when managing inspectable attempts across configured providers is the priority.

Models such as MiMo, Qwen or DeepSeek are inference choices, not alternative workspaces. Their tool use, context handling and task completion still need evaluation with the intended configuration. See the website's [sourced comparison](https://burohq.dev/#compare).

## CLI and configuration

The CLI uses the same feature APIs as the interface. JSON arguments can be inline, `@file.json`, or `-` for stdin. Use a private file or stdin for credentials.

```sh
npm run cli -- status
npm run cli -- projects.list
npm run cli -- projects.connect '{"root":"/path/to/project"}'
npm run cli -- tasks.create @task.json
npm run cli -- runs.start '{"taskId":"TASK_ID"}'
npm run cli -- watch RUN_ID
npm run cli -- results.inspect '{"runId":"RUN_ID"}'
```

`PROJECT_DATA_DIR` selects the data directory (default `.buro`); `PROJECT_DAEMON_PORT` selects the service port (4341); `PROJECT_DAEMON_URL` selects the CLI service URL. `BURO_UI_PORT` selects the launcher UI port (4317), `BURO_OPEN_BROWSER=0` disables automatic opening, and `BURO_UI_URL` selects the page opened by `cli open`.

Optional review is disabled by default, with one editable participant. `maxRounds`, `maxInspectionTurns` and `maxReportTurns` default to `null`; saved numeric settings are retained. A failed or limited review does not make a run fully completed. Session tools can opt into `maxRequests` and reserve tool-free reporting requests within that allowance using `reportRequests`. Neither introduces an implicit global budget. See the [core checkpoint](docs/CORE-CHECKPOINT-2026-11-30.md) for the frozen contracts and their tests.

## Development

```sh
npm ci
npm run check
npm test
npm run test:e2e
npm run test:style
npm run build
```

These checks do not call live models or publish real PRs. Browser and launcher tests need localhost access. `npm run fix` applies lint and formatting fixes; `npm run format` changes formatting only. See [code style](docs/CODE-STYLE.md) and [module ownership](docs/STRUCTURE.md).

For an explicitly requested live evaluation, `npm run evaluate:model -- queue MODEL_CONNECTION_ID` or `review MODEL_CONNECTION_ID` uses a saved connection while the daemon is stopped. Live evaluations incur provider usage; ordinary tests do not.

## Documentation

- [Architecture and diagrams](ARCHITECTURE.md), [module boundaries](docs/STRUCTURE.md), [core checkpoint](docs/CORE-CHECKPOINT-2026-11-30.md)
- [Model connections, context, usage and limits](docs/MODELS.md)
- [Evaluations and evidence](docs/EVALUATION.md), including cloud controls, RTX profiles and team experiments
- [Historical implementation notes](docs/archive/README.md)

[MIT](LICENSE)
