import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';
import { NativeSandbox } from '../../modules/commands/native-sandbox.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.resolve(process.argv[2] ?? '');
if (!process.argv[2])
  throw new Error('Pass a private repository study directory. Optional second argument is a public output path; third is an earlier interrupted setup report.');

const report = JSON.parse(await fs.readFile(path.join(directory, 'report.json'), 'utf8'));
const setup = process.argv[4] ? JSON.parse(await fs.readFile(path.resolve(process.argv[4]), 'utf8')) : undefined;
const checksFile = path.join(directory, 'code-checks.json');
const secondaryDirectory = path.join(directory, 'secondary-oracles');
await fs.mkdir(secondaryDirectory, {
  recursive: true,
});
const shutdownSource = (await fs.readFile(path.join(root, 'tests/integration/transport-lifecycle.test.ts'), 'utf8')).replace(/^ {2}assert.equal\(results\[1\].*reason.outcome.*\);\n/m, '');
const shutdownHash = createHash('sha256').update(shutdownSource).digest('hex');
const checks = await fs.readFile(checksFile, 'utf8').then(JSON.parse).catch((error) => {
  if (error.code !== 'ENOENT')
    throw error;

  return {};
});
const commands = new SandboxedCommands({
  sandbox: new NativeSandbox({
    readPaths: [path.join(root, 'node_modules'), secondaryDirectory],
    privatePaths: [path.join(root, '.buro/private')],
  }),
});
const cases = [];
try {
  for (const row of report.cases) {
    const db = new DatabaseSync(path.join(directory, row.label, 'data/private/state.sqlite'), {
      readOnly: true,
    });
    const read = (namespace) => db.prepare('SELECT data FROM records WHERE namespace=?').all(namespace).map((row) => JSON.parse(row.data));
    let sessions;
    let run;
    let notes;
    try {
      run = read('runs')[0];
      sessions = read('conversations').filter((row) => row.sequence === -1);
      notes = read('work-state');
    } finally { db.close(); }
    if (!checks[row.label] || checks[row.label].stderr?.includes('sandbox_apply: Operation not permitted')) {
      const files = row.changedPaths.map((file) => "'" + file.replaceAll("'", "'\\''") + "'").join(' ');
      const result = await commands.run({
        workspace: run.workspace,
        argv: ['/bin/bash', '-e', '-o', 'pipefail', '-c', 'npm run typecheck' + (files ? ' && ./node_modules/.bin/eslint -- ' + files : '')],
        timeoutMs: 60000,
        maxOutputBytes: 32768,
        allowNetwork: false,
        signal: AbortSignal.timeout(65000),
      });
      checks[row.label] = { passed: result.exitCode === 0 && !result.error, exitCode: result.exitCode, error: result.error, stdout: result.stdout, stderr: result.stderr };
      await fs.writeFile(checksFile, JSON.stringify(checks, null, 2) + '\n');
    }

    if (row.fixtureId === 'native-lifecycle' && (checks[row.label].shutdown?.hash !== shutdownHash || checks[row.label].shutdown?.stderr?.includes('sandbox_apply: Operation not permitted'))) {
      const destination = path.join(secondaryDirectory, row.label);
      await fs.mkdir(path.join(destination, 'tests/integration'), {
        recursive: true,
      });
      await fs.cp(path.join(root, 'tests/fixtures'), path.join(destination, 'tests/fixtures'), {
        recursive: true,
      });
      const filename = path.join(destination, 'tests/integration/transport-lifecycle.test.ts');
      await fs.writeFile(filename, shutdownSource.replaceAll('../../modules/', path.join(run.workspace, 'modules') + '/').replaceAll('../../agent/', path.join(run.workspace, 'agent') + '/'));
      const result = await commands.run({
        workspace: run.workspace,
        argv: [process.execPath, '--test', '--test-name-pattern', 'close terminates', filename],
        timeoutMs: 15000,
        maxOutputBytes: 32768,
        allowNetwork: false,
        signal: AbortSignal.timeout(20000),
      });
      checks[row.label].shutdown = { hash: shutdownHash, passed: result.exitCode === 0 && !result.error, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
      await fs.writeFile(checksFile, JSON.stringify(checks, null, 2) + '\n');
    }

    const main = sessions.find((session) => !session.parentId);
    const directHelpers = sessions.filter((session) => session.parentId === main?.id).length;
    const nestedHelpers = sessions.filter((session) => session.parentId && session.parentId !== main?.id).length;
    const shapeMatched = row.mode === 'solo' ? directHelpers === 0 && nestedHelpers === 0 : directHelpers === 1 && nestedHelpers === 0;
    const toolCount = (name) => row.analysis.sessions.reduce((sum, session) => sum + (session.toolCounts[name] ?? 0), 0);
    const requests = report.requests.filter((request) => request.label === row.label).length;
    cases.push({
      label: row.label,
      fixtureId: row.fixtureId,
      mode: row.mode,
      repeat: row.repeat,
      status: row.status,
      dispatched: requests > 0,
      stoppingCondition: row.stopReason ? 'experiment-allowance' : row.error?.includes('shared model-attempt budget') ? 'application-request-allowance' : row.error?.includes('malformed JSON') ? 'invalid-model-response' : row.status,
      filesPassed: row.filesPassed,
      allowedFilesOnly: row.allowedFilesOnly,
      oraclePassed: row.verification.passed,
      codeChecksPassed: checks[row.label].passed,
      shutdownPromptlyPassed: checks[row.label].shutdown?.passed,
      directHelpers,
      nestedHelpers,
      shapeMatched,
      passed: row.passed && shapeMatched && checks[row.label].passed && checks[row.label].shutdown?.passed !== false,
      attempts: row.ledger.attempts,
      requests,
      unknownUsageAttempts: row.ledger.unknownAttempts,
      estimatedCost: row.ledger.estimatedCost,
      partialCost: row.ledger.partial,
      usage: row.ledger.usage,
      wallSeconds: row.wallSeconds,
      changedPaths: row.changedPaths,
      checkpoints: notes.length,
      checkpointUpdates: toolCount('work_update'),
      checkpointReads: toolCount('work_read'),
      verificationRuns: toolCount('verification_run'),
      verificationLists: toolCount('verification_list'),
      ordinaryCommands: toolCount('command'),
      readCommands: toolCount('command_read'),
      failedTools: row.analysis.sessions.reduce((sum, session) => sum + session.failedTools, 0),
      compactions: row.analysis.sessions.reduce((sum, session) => sum + session.compactions, 0),
      identicalReadRepeats: row.analysis.identicalReadRepeats,
      crossSessionReadRepeats: row.analysis.crossSessionReadRepeats,
      stopReason: row.stopReason,
    });
  }
} finally { await commands.close(); }
const sum = (rows, field) => rows.reduce((value, row) => value + (row[field] ?? 0), 0);
const byMode = Object.fromEntries(['solo', 'team'].map((mode) => {
  const rows = cases.filter((row) => row.mode === mode);
  return [mode, { plannedCases: report.plan.filter((row) => row.mode === mode).length, dispatchedCases: rows.filter((row) => row.dispatched).length, blockedBeforeDispatch: rows.filter((row) => !row.dispatched).length, passed: rows.filter((row) => row.passed).length, filesPassed: rows.filter((row) => row.filesPassed).length, completed: rows.filter((row) => row.status === 'completed').length, shapeMatched: rows.filter((row) => row.dispatched && row.shapeMatched).length, requests: sum(rows, 'requests'), estimatedCost: sum(rows, 'estimatedCost'), wallSeconds: sum(rows, 'wallSeconds') }];
}));
const combinedAllowance = {
  budgetUsd: setup?.allowance.budgetUsd ?? report.allowance.budgetUsd,
  physicalRequests: report.allowance.physicalRequests + (setup?.allowance.physicalRequests ?? 0),
  knownUsdAtUpperRates: report.allowance.knownUsdAtUpperRates + (setup?.allowance.knownUsdAtUpperRates ?? 0),
  allocatedUsdAtUpperRates: report.allowance.allocatedUsdAtUpperRates + (setup?.allowance.allocatedUsdAtUpperRates ?? 0),
  unknownUsageRequests: report.allowance.unknownUsageRequests + (setup?.allowance.unknownUsageRequests ?? 0),
};
const summary = { sourceRevision: report.sourceRevision, scriptHash: report.scriptHash, harnessManifest: report.harnessManifest, secondaryShutdownOracleHash: shutdownHash, model: report.model, pricing: report.pricing, plannedCases: report.plan.length, attemptedCases: cases.length, measuredCases: cases.filter((row) => row.dispatched).length, baselines: report.baselines.map((row) => ({ fixtureId: row.fixtureId, originalPassed: row.originalPassed, regressedPassed: row.regressedPassed })), allowance: report.allowance, combinedAllowance, byMode, cases, limitations: [...report.limitations, 'Acceptance also requires post-run type checks, lint of changed paths and the intended solo/team shape.', 'A separate post-run native shutdown oracle adds a two-second completion deadline; the original frozen oracle could accept eventual request timeout. Its primary result is retained separately.', 'Local QA ran concurrently on the same host; observed wall times are not isolated model-throughput measurements.', 'The frozen experiment guard used an untyped local refusal; the final blocked case therefore appears unknown in the application ledger despite zero physical dispatches. A later harness change reports an explicit not-dispatched outcome.'] };
if (process.argv[3])
  await fs.writeFile(path.resolve(process.argv[3]), JSON.stringify(summary, null, 2) + '\n');

console.log(JSON.stringify({
  measuredCases: summary.measuredCases,
  byMode,
}, null, 2));
