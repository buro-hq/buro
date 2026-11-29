/** Controlled regressions in actual Buro modules, not independent toy implementations. */
export const repositoryCases = [
  {
    id: 'connection-admission',
    title: 'Keep connection admission consistent across replacement and catalogue drafts',
    description: 'Fix concurrency admission in modules/models/transports.ts. While a request is active, replacing the same connection ID must preserve its existing concurrency allowance. Catalogue drafts must not change active shared-resource capacities. Preserve transport defaults, endpoint validation, cancellation and ordinary model discovery. Existing transport lifecycle tests reproduce the problem. Add focused tests if useful; do not change existing tests or other production files.',
    files: ['modules/models/transports.ts'],
    test: 'tests/integration/transport-lifecycle.test.ts',
    pattern: 'replacing a connection|draft catalogue',
    mutations: [
      ['connection = connections.get(config.id) ?? fresh;', 'connection = fresh;'],
      ["if (active || purpose === 'catalogue')", 'if (active)'],
    ],
  },
  {
    id: 'native-lifecycle',
    title: 'Prevent overlapping native turns and terminate every owned native process',
    description: 'Fix lifecycle races in modules/engines/codex-backend.ts. Concurrent turns for the same native session/workspace must not share mutable controller state. close must terminate active native processes even when process reuse is disabled, and queued work must fail before starting another process after close. Preserve compatible thread reuse, usage accounting, transport admission and tool ownership. Existing transport lifecycle tests reproduce the problem. Add focused tests if useful; do not change existing tests or other production files.',
    files: ['modules/engines/codex-backend.ts'],
    test: 'tests/integration/transport-lifecycle.test.ts',
    pattern: 'reused native conversation|close terminates',
    mutations: [
      [/return this\.gate\.run\(input\.signal, async \(\) => \{[\s\S]*?\n {4}\}\);/, 'return this.gate.run(input.signal, () => this.request(input));'],
      ['      saved.input = input;\n', ''],
      ['const connections = [...this.connections];', 'const connections = [...this.controllers.values()].map((controller) => controller.connection);'],
    ],
  },
  {
    id: 'verification-fail-fast',
    title: 'Do not save a verification success after an earlier shell statement failed',
    description: 'Fix verification_run in modules/commands/verification-tools.ts. A command such as false; printf should-not-run currently returns success and may be cached. Failed shell statements and pipelines must fail verification and must not leave a reusable success. Preserve explicit receipt reuse and ordinary command behavior. Existing work continuity tests reproduce the problem. Add focused tests if useful; do not change existing tests or other production files.',
    files: ['modules/commands/verification-tools.ts'],
    test: 'tests/integration/work-continuity.test.ts',
    oracle: 'tests/fixtures/repository-verification.mjs',
    pattern: 'verification shell failures',
    mutations: [["argv: ['/bin/bash', '-o', 'pipefail', '-e', '-c', command]", "argv: ['/bin/bash', '-o', 'pipefail', '-c', command]"]],
  },
];

/** Refuses mismatched snapshots instead of measuring a task whose regression was not introduced. */
export const introduceRegression = (text, mutations) => {
  for (const [before, after] of mutations) {
    const changed = text.replace(before, after);
    if (changed === text)
      throw new Error('Repository regression does not match the selected source revision.');

    text = changed;
  }
  return text;
};
