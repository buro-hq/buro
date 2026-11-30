# Folder conventions and module ownership

The runtime, public-entry-point and frontend migration is implemented as of 29 November 2026. These boundaries organize application code; they do not add execution phases or required agent roles.

## Runtime boundaries

`modules/` contains server features. `src/` contains the browser application. `agent/` is the portable SDK and has no application dependency. Root `shared/contracts/` owns transport data shapes and API request/response types. Root `shared/lib/` owns the browser-safe API client used by UI, CLI and automation. Browser-only infrastructure belongs in `src/shared/`.

Storage ports, private credentials, provider continuation, live processes and execution adapters remain server-owned. Common contracts do not import server implementation. Sampling settings belong to the SDK contract rather than a provider implementation.

Clients import data types through `#shared/contracts` and the common client through `#shared/lib`. These are the authoritative definitions; old server contract/client forwarding files were removed.

## Server features

All 24 server modules have an `index.ts` with explicit exports. Consumers in another feature, the daemon, CLI and scripts use `#modules/<feature>`. Imports inside a feature are relative. Node package imports resolve these entries during direct TypeScript execution; the server needs no additional alias loader.

Small modules remain flat. Service and registry filenames are short within their owner: `sessions/service.ts`, `sessions/store.ts`, `models/catalog.ts`, `models/registry.ts`. Backend variants and different command tools retain descriptive names where there is a real distinction.

`SessionService` owns conversation identity, active turns, cancellation, model switching, the common loop and conversation persistence. Its request/execution responsibilities are separate:

| Owner                        | Responsibility                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `sessions/views.ts`          | Portable request projections, density calibration and copied checkpoints                |
| `sessions/model-turn.ts`     | Backend request identity, frozen prices, attempt accounting and joined native callbacks |
| `sessions/tool-execution.ts` | Tool dispatch, workspace evidence, recurrence observations and full-output receipts     |
| `sessions/history.ts`        | Interrupted-exchange repair and portable response accumulation                          |

Helpers return new conversation additions to the session owner. They do not own an independent mutable conversation or call back into a service locator. Native callbacks remain sequential, completed tool results survive canceled post-execution evidence, and private continuation stays with the selected model adapter.

`runs/checkpoint.ts` derives stop observations from saved actions, repository metadata and explicit agent notes. These observations are separate from completion claims and do not dispatch inference. Run composition supplies read ports; result application remains owned by `results`. Repository inspection can omit patch serialization for this metadata-only view. Retry projection keeps inherited history saved while replacing its active request prefix with a bounded checkpoint, and interrupted-exchange repair preserves that boundary.

Review uses the existing session loop with independently configurable inspection and reporting allowances. The shared work budget remains authoritative. Review findings, limited coverage, actual commands and read-only access are separate from the executor's result. A reusable planning participant is application data in the agent catalog, not a new runtime phase or a source-project instruction.

An ordinary session invocation can opt into `reportRequests`, reserving tool-free requests inside its `maxRequests`. The sessions module validates the allowance and controls the transition; agent tools only pass the explicit options. Tool definitions and actual dispatch both use the reporting scope. No agent name enables the reservation, and no extra budget is granted.

`ApplicationOptions` accepts `commands` and `workspaces` alongside storage, transports, publishers and material loaders. Defaults use the existing isolated commands and Git workspaces. The application closes its command adapter once after work has stopped; workspace adapters implement preparation without acquiring a new global lifecycle contract. Supplying an adapter does not require replacing tools after composition.

## Browser slices

The UI uses Feature-Sliced Design. Pages own page-specific logic, features own user actions, widgets compose features, and entities hold reusable domain controls. Shared UI uses Atomic Design categories. All source filenames use kebab-case; exported symbols retain their usual PascalCase/camelCase names.

```text
src/
  main.tsx
  app/
    index.ts
    ui/application.tsx
  pages/
    models/
    tasks/
    runs/
    office/
    materials/
    agents/
    settings/
    presets/
  widgets/
    run-detail/
  features/
    edit-model/
    edit-task/
    connect-project/
    session-history/
    run-preview/
    publish-run/
    run-review/
    run-progress/
    work-state/
    presets/
  entities/
    run/
    preset/
  shared/
    api/
    i18n/
    theme/
    lib/
    ui/
      atoms/
      molecules/
```

A cross-slice import uses its public `@/<layer>/<slice>` entry; internal files use relative paths. Dependencies go to lower layers. Shared segments can use other shared segments through their public entries. The browser reads shared DTOs rather than importing server interfaces or storage types.

## Tests and enforcement

Tests live under `tests/unit`, `tests/integration` and `tests/e2e`, with shared fixtures under `tests/fixtures`. Unit tests cover isolated transformations and tooling rules; integration tests exercise feature/provider interaction, files and process boundaries; e2e covers browser/launcher workflows. A focused test may import its implementation directly. Product features still use their owners' public entries.

`npm test` includes unit and integration directories explicitly. `npm run test:e2e` covers browser scenarios; `npm run test:style` remains a focused tooling check. Moving tests also updates fixture URLs and independent discovery scripts.

`npm run check` enforces server entries, runtime separation and FSD import directions with `tooling/eslint-boundaries.mjs`, in addition to formatting, lint and types. Regression examples exercise both permitted contracts and rejected implementation dependencies. The rule inspects static imports, re-exports and literal dynamic imports; it is a source organization check, not a runtime permission boundary.

Validation completed with 203 unit/integration tests, all three browser scenarios, lint/format/types and the production build. This confirms local behavior across the refactor; it does not measure a model quality or token-cost improvement. No paid inference was needed for these checks.
