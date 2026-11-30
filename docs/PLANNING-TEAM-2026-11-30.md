**Команда с планированием: ограниченные прогоны, 30 ноября 2026**

Последний результат: отдельная проверка планировщика с резервом под ответ вернула план за четыре запроса и 71.3 секунды. Механизм завершения сработал, но план не принят: он неверно трактует выброшенную строку и пропускает часть требований. Исполнитель в этой проверке не запускался. Предыдущий командный прогон остановлен через пять минут после 21 запроса с ошибками типов и сборки. Детали обоих повторов находятся в конце отчета; исходные данные первой попытки сохранены отдельно.

Первая попытка не прошла: за пять минут команда не вернула план и не приступила к реализации. Сохраненный профиль планировщика был доступен в каталоге, но модель создала участника без `agentId`, поэтому его инструкции не применились. Качество самого установленного профиля этим прогоном не измерено.

**Условия.** Та же ограниченная задача `fallbackOnError` в отдельной копии basic-context-resolver: оба метода resolver, выключенное по умолчанию поведение, включенная обработка ошибки, тесты и README. Исполнитель должен был сначала вызвать установленного участника `Planning and checks`, получить план и критерии приемки, затем реализовать изменение. Независимое ревью включено через существующие настройки. Это явно заданный сценарий конкретного прогона, без новой обязательной фазы в коде Буро.

Модель всех участников — MiMo 9B Q4_K_M, Ollama на Windows/RTX. Контекст 32K, до 2048 выходных токенов на ответ с thinking, повторы транспорта отключены. Общий предел на исполнителя, планирование и ревью — 24 физических попытки и 300 секунд. Дополнительного прогрева или скрытых запросов не было. Runtime зафиксирован с хешами текущих файлов, профиль скопирован из пользовательских данных в отдельный каталог испытания. Оригинальные проекты закрыты для модельных команд.

До inference проверен стенд: существующие 40 тестов зеленые, защищенные проверки воспроизводят отсутствие нового поведения, эталонная реализация проходит все 16 проверок и TypeScript. Эталон и защищенный тест модели недоступны.

| Наблюдение                             | Результат                                                    |
| -------------------------------------- | ------------------------------------------------------------ |
| Время                                  | 300.1 секунды, остановка по времени                          |
| Физические запросы                     | 23 из общего предела 24                                      |
| Основная сессия                        | 8 запросов                                                   |
| Участник с заданием на планирование    | 15 запросов                                                  |
| Профиль вызван через `agentId`         | Нет, хотя каталог был прочитан и профиль в нем присутствовал |
| Собственные инструкции дочерней сессии | 0 байт; инструкции сохраненного профиля не загружены         |
| Доступ участника планирования          | На чтение                                                    |
| Готовый план                           | Нет                                                          |
| Измененные файлы                       | Нет                                                          |
| Модельные тесты, линтер, типы, сборка  | Не запускались                                               |
| Автоматическое ревью                   | Не начато, статус skipped                                    |
| Итоговая приемка                       | Нет                                                          |

Основная сессия сначала сама прочитала восемь файлов, затем получила каталог и вызвала `session_start` с кратким заданием и фактами, но без идентификатора профиля. Дочерний участник повторно прочитал значительную часть тех же файлов и продолжил исследование. Зафиксированы восемь повторных чтений между сессиями и около 22 КБ повторного вывода. Повторное чтение само по себе может быть обоснованным, но здесь до готового плана и правок дело не дошло.

У участника планирования пять завершенных ответов обрезаны с `finish=length`; последний запрос прерван общим таймером. В завершенных ответах сообщено 256 104 входных токена, 218 939 кешированных входных и 11 688 выходных. Счетчики последней прерванной попытки неполные. Попадания в кеш не превратились в принятую задачу.

**Независимые проверки после остановки.** Рабочая копия осталась на исходном коде. Существующие 40 тестов, ESLint, TypeScript и сборка проходят. Новая проверка дает 8 из 16: новое поведение не реализовано, остальные проверки проверяют уже существовавшие свойства. Это не частично готовая реализация.

В сыром исследовательском отчете широкий matcher пометил `agentChecks.tests=true`, потому что команда читала `vitest.config.*`. Реального запуска тестов не было. Исходный отчет не изменен; отдельный независимый вердикт исправляет эту отметку. Общая отрицательная приемка не меняется.

**Выводы.** Проверка показала сбой выбора и использования сохраненного участника: модель получила каталог, но создала сессию без его ID. Механизм Буро корректно сохранил оба разговора, общий бюджет и итог остановки, не объявил задачу успешной и не запустил ревью незавершенной реализации. Заданный предел не был превышен, модели после прогона выгружены. Состояние исходных проектов до и после совпадает.

Следующие изменения стоит проверять отдельно: краткий каталог с ID, назначением и инструментами вместо полного текста всех инструкций; возможность задать участнику предел ходов обычным параметром вызова. Это общие средства управления командой, без специальных условий по имени планировщика. В этом прогоне такие исправления в код не вносились, дополнительные попытки не запускались.

Предыдущий одиночный прогон оставил неполную реализацию и прошел 12 из 16 новых проверок. Он выполнялся на другой версии runtime, поэтому здесь нет строгого сравнения вклада одного только планировщика. Польза корректно подключенного профиля остается открытым вопросом.

**Данные.** Сырой отчет, отдельная БД, runtime и workspace: `artifacts/mimo-bonsai-2026-11-30-1/medium-backend-fallback-team-1`. Независимая оценка — `independent-verdict.json`. Сводка без внутренних путей и сырых команд: [JSON](assets/research/planning-team-2026-11-30.json). Механизм продолжения и установленный профиль описаны [здесь](RUN-COMPLETION-RECOVERY-2026-11-30.md).

**Implementation follow-up, 30 November 2026.** The ordinary collaboration tools now return a compact profile catalog with ID first, name, description and default tools. Full instructions remain in the agent service and editor, and load when `session_start` receives `agentId`. The tool description and parameter explain that selection explicitly. The start response confirms the selected ID, or `null` for an inline collaborator; omission never guesses a profile by name.

Both `session_start` and `session_send` now accept an optional positive safe integer `maxRequests`, passed to the existing session-turn allowance. The assignment tells the child its limit. Output continuations consume that allowance; exhaustion returns `TURN_ALLOWANCE_REACHED` without an extra report request. Each follow-up chooses its own limit. The shared work budget and access restrictions still apply. No mandatory planning phase or model-specific branch was added.

Offline replay of the saved catalog produced 406 bytes instead of 2374, removing 1968 bytes of profile instructions and metadata from this tool response. This measures response size, not task cost or model reliability. All 249 tests and `npm run check` pass, including profile selection, bounded truncated output, independent follow-up limits, invalid input rejection and shared-budget enforcement. No new RTX inference was launched. The original trial and its negative verdict are unchanged; live planning quality after these changes remains unmeasured.

**Live follow-up with a four-request planning allowance.** A subsequent user-authorized trial used the same functional task and model settings in a fresh disposable checkout, with the updated runtime frozen and hashed separately. The coordinator was explicitly asked to select the saved profile by ID, set `maxRequests: 4`, wait for its result and continue without extending or retrying planning if the allowance was exhausted. The shared limit remained 24 physical requests and 300 seconds. Both runtime and delegation guidance changed, so this is not a matched A/B comparison.

| Observation                  | Follow-up result                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| Whole attempt                | Interrupted at 300.1 seconds, 21 physical requests                                               |
| Executor / planning requests | 17 / 4                                                                                           |
| Profile selection            | Correct ID; saved instructions match their recorded hash, read-only access retained              |
| Catalog                      | 406 bytes, without full instructions                                                             |
| Planning result              | No plan; `TURN_ALLOWANCE_REACHED` after 10.61 seconds, reported to the coordinator, no retries   |
| Planning actions             | Six `read_file` and two `list_files` calls across four model responses; no output-length stops   |
| Executor output              | Four completed responses ended with `finish=length`; three source files changed, no final answer |
| New tests and README         | Not added                                                                                        |
| Review                       | Skipped because implementation did not finish                                                    |
| Independent QA               | ESLint passes; TypeScript, full build and test command fail                                      |
| Protected behavior checks    | All 16 blocked before execution by a transform error; no behavioral pass rate established        |

The selection and allowance mechanisms worked in this trial. Useful planning did not: all four responses requested more inspection, including the last permitted response. There was no final answer reserved inside that allowance. Raising the output-token limit would not address these particular planning responses, which were not truncated. This does not establish that four requests are sufficient for every task, or that a larger allowance would necessarily produce a useful plan.

The executor changed only permitted paths: `src/context/types.ts`, `src/context/normalize.ts` and `src/context/resolver.ts`. TypeScript confirms a duplicate `buildFinalContext` import, an import from a module that does not export that function, and a `PlatformBackendResult` argument where `UniversalContext` is required. The resolver test suite and protected suite cannot load. The other 33 existing tests pass, but the overall existing-test command fails; the seven resolver tests were not executed. The full build fails during declaration generation even though its JavaScript bundles were emitted. Static inspection also finds that the rewritten resolver removed the `backendCollectMs` measurement. The candidate was preserved without manual fixes or applying its patch to an original project.

The model itself ran no tests, lint, type check or build. Its sole command inspected the test directory and public exports. Unlike the first trial's broad matcher, this harness uses conservative single-command matching and does not count configuration reads as checks; the actual command receipt was independently inspected.

Reported usage is 223,508 input, 193,174 cached input and 12,124 output tokens; one interrupted attempt has incomplete accounting. Six identical cross-session reads repeated 19,288 output bytes. These figures do not establish monetary savings or accepted-task efficiency. The shared budget was not exceeded, original Git statuses match before and after, and Ollama's final loaded-model list is empty.

The next focused experiment should test an optional final-report reservation inside a collaborator's existing allowance, with explicit incomplete-coverage reporting, instead of merely increasing its budget. This is a recommendation, not an implemented phase or a new automatic run. It should remain configurable for any participant. The executor's repeated output truncation is a separate limitation and needs its own controlled test.

Raw data, runtime and checkout: `artifacts/mimo-bonsai-2026-11-30-1/medium-backend-fallback-team-2`; frozen harness: `team-medium-2.mjs`; independent verdict: `medium-backend-fallback-team-2/independent-verdict.json`. Sanitized [follow-up JSON](assets/research/planning-team-followup-2026-11-30.json) is separate from the original trial's data. No further inference was launched in this follow-up.

**Optional report reservation: implementation and isolated check.** `SessionTurn`, `session_start` and `session_send` now accept `reportRequests`, a positive integer no greater than an explicitly supplied `maxRequests`. The final requests are reserved inside that total. At the boundary the session receives a prompt to report observed evidence and explicit gaps, tools are removed from the request, actual dispatch is restricted to an empty tool scope, and native callbacks receive read-only access. The transition is recorded as `session.reporting`. Omission preserves ordinary tool use; neither this option nor a per-child request cap is enabled by default. Earlier completion remains possible, and follow-ups choose their own options.

The reservation does not grant an extra request, ensure that a report finishes, establish complete coverage or bypass shared admission and cancellation. A truncated report may continue only within the existing allowance. Validation rejects inconsistent limits before creating a child or appending work. Six new regression tests cover tool-free reporting, follow-ups, output continuation and exhaustion, actual proposal/native dispatch denial, and shared-budget rejection. All 255 tests and `npm run check` passed.

One subsequent user-authorized check invoked only the installed planner, using the previous delegation assignment and task in a fresh read-only copy. The host selected the profile; there was no coordinator-model inference, executor, independent reviewer or implementation attempt. The cap was four physical requests with retries disabled, `reportRequests: 1`, and a 120-second deadline. Context, output limit and thinking settings stayed unchanged.

| Observation                 | Isolated planning result                                           |
| --------------------------- | ------------------------------------------------------------------ |
| Time and calls              | 71.3 seconds, four completed requests                              |
| Requests 1–3                | Seven permitted tools advertised                                   |
| Request 4                   | No tools, report prompt present, final `finish=stop`               |
| Tool actions                | Six file reads, one directory-listing command and `work_read`      |
| Existing test files read    | None; only their directory was listed                              |
| Output-length stops         | None                                                               |
| Final plan                  | Returned, but rejected on task-contract review                     |
| Edits and actual checks     | None; all 29 tracked file contents and Git status stayed unchanged |
| Models loaded after cleanup | None                                                               |

The key defect is concrete: the task requires a thrown string to appear after `Backend collection failed: `. The proposed helper and acceptance check instead require `Unknown backend error` for a string. Passing that plan directly to an executor would carry the wrong behavior into its tests. The proposed design also leaves inconsistent fallback helpers unresolved, and its acceptance list omits the required backend-factory failure case. These are problems in a draft plan, not compile errors in applied code. The model correctly states that it made no edits and ran no checks, but also calls the host Linux without an observed platform check.

The mechanism is accepted for this isolated check; the plan is not accepted, and no task implementation is claimed. This is one sample, not a matched A/B study or evidence of better whole-task reliability. The read/report reservation remains an optional invocation setting, following the user's preference against mandatory workflow blocks. Existing review defaults were inspected but not modified in this implementation step: fresh settings still contain two rounds and 4/2 inspection/report limits, with review disabled; stored user overrides remain authoritative. Shared work budgets and per-child caps remain unset unless explicitly supplied. Removing the remaining review defaults is a separate proposed change.

All four attempts have reported token usage: 26,403 input, 8,959 cached input and 3,035 output tokens. `unknownAttempts` is zero. The ledger's `partial=true` reflects incomplete monetary estimates without configured pricing here, not an interrupted attempt. The final request reported zero cached input tokens. Tool/template and prompt changes may affect cache reuse, but this single observation does not establish the cause or monetary effect.

Raw data, wire requests, frozen runtime and untouched copy: `artifacts/mimo-bonsai-2026-11-30-1/planner-report-reservation-1`. The final draft is saved as `plan.md`, with separate `independent-verdict.json`; the frozen harness is `planner-report-reservation.mjs`. Sanitized [reservation JSON](assets/research/planner-report-reservation-2026-11-30.json) separates successful reporting from rejected plan quality. No further model run was started.

**Later defaults follow-up.** The user subsequently authorized removing the remaining implicit review caps. Round, inspection and report defaults are now all `null`, with explicit saved limits preserved. A separate small coding trial completed with correct source and six new tests; its final report still overstates pipeline exit-code evidence. See the [small-task checkpoint](SMALL-TASK-COMPLETION-2026-11-30.md). Earlier planning trials and their verdicts remain unchanged.
