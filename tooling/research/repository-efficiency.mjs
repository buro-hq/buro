import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { safeGit } from '../../modules/repositories/git.ts';
import { ExperimentBudget } from './experiment-budget.mjs';
import { analyzeTeam } from './analyze-team.mjs';
import { repositoryCases, introduceRegression } from './repository-cases.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const flags = Object.fromEntries(process.argv.slice(2).map((value) => value.replace(/^--/, '').split(/=(.*)/s, 2)));
const repeats = Number(flags.repeats ?? 2);
if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 4)
  throw new Error('repeats must be 1..4.');

const plan = [];
for (let repeat = 1; repeat <= repeats; repeat++)
  for (const fixture of repeat % 2 ? repositoryCases : [...repositoryCases].reverse())
    for (const mode of repeat % 2 ? ['solo', 'team'] : ['team', 'solo'])
      plan.push({
        label: `${fixture.id}-${mode}-${repeat}`,
        fixtureId: fixture.id,
        mode,
        repeat,
      });
if (!Object.hasOwn(flags, 'live') && !Object.hasOwn(flags, 'prepare')) {
  console.log(JSON.stringify({
    paid: false,
    note: 'Plan only. --prepare checks regression oracles without inference. --live requires --connection, --rates and --revision.',
    plan,
  }, null, 2));
  process.exit(0);
}

if (!flags.revision || (Object.hasOwn(flags, 'live') && (!flags.connection || !flags.rates)))
  throw new Error('An immutable revision is required; live runs also need an explicit connection and dated rates.');

const revision = (await safeGit(['rev-parse', '--verify', flags.revision + '^{commit}'], {
  cwd: root,
})).stdout.trim();
const output = path.resolve(root, flags.output ?? `artifacts/repository-efficiency-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await fs.mkdir(output, {
  recursive: false,
  mode: 0o700,
});
const archive = path.join(output, 'repository.tar');
await safeGit(['archive', '--format=tar', '--output', archive, revision], {
  cwd: root,
});
const { execFile } = await import('node:child_process');
const { promisify } = await import('node:util');
const exec = promisify(execFile);
const extract = async (directory) => {
  await fs.mkdir(directory, {
    recursive: true,
  });
  await exec('tar', ['-xf', archive, '-C', directory]);
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
};
const runtime = path.join(output, 'runtime');
await extract(runtime);
const load = (filename) => import(pathToFileURL(path.join(runtime, filename)).href);
const { ProviderFailure } = await load('agent/contracts/provider-errors.ts');
const [{ createApplication }, { modelTransports }, { SandboxedCommands }, { NativeSandbox }, { SqliteStorage }, { fileTools }, { commandTools }, { verificationTools }] = await Promise.all([
  load('modules/application/create-application.ts'),
  load('modules/models/transports.ts'),
  load('modules/commands/sandboxed-commands.ts'),
  load('modules/commands/native-sandbox.ts'),
  load('modules/storage/sqlite-storage.ts'),
  load('modules/files/file-tools.ts'),
  load('modules/commands/command-tools.ts'),
  load('modules/commands/verification-tools.ts'),
]);
const oracleDirectory = path.join(output, 'oracles');
await fs.mkdir(path.join(oracleDirectory, 'tests/integration'), {
  recursive: true,
});
await fs.cp(path.join(runtime, 'tests/fixtures'), path.join(oracleDirectory, 'tests/fixtures'), {
  recursive: true,
  mode: constants.COPYFILE_FICLONE,
});
const protectedPaths = [path.join(root, '.buro/private'), oracleDirectory];
const oracleCommands = new SandboxedCommands({
  sandbox: new NativeSandbox({
    readPaths: [path.join(root, 'node_modules'), oracleDirectory],
    privatePaths: [path.join(root, '.buro/private')],
  }),
});
const oracle = async (fixture, workspace, label) => {
  const directory = path.join(oracleDirectory, label);
  await fs.mkdir(path.join(directory, 'tests/integration'), {
    recursive: true,
  });
  await fs.cp(path.join(oracleDirectory, 'tests/fixtures'), path.join(directory, 'tests/fixtures'), {
    recursive: true,
  });
  const text = (await fs.readFile(fixture.oracle ? path.join(root, fixture.oracle) : path.join(runtime, fixture.test), 'utf8')).replaceAll('../../modules/', path.join(workspace, 'modules') + '/').replaceAll('../../agent/', path.join(workspace, 'agent') + '/');
  const filename = path.join(directory, fixture.oracle ?? fixture.test);
  await fs.writeFile(filename, text);
  const result = await oracleCommands.run({
    workspace,
    argv: [process.execPath, '--test', '--test-name-pattern', fixture.pattern, filename],
    env: { BURO_SUBJECT: workspace },
    timeoutMs: 20000,
    maxOutputBytes: 32768,
    allowNetwork: false,
    signal: AbortSignal.timeout(25000),
  });
  return { passed: result.exitCode === 0 && !result.error && !result.interrupted, exitCode: result.exitCode, error: result.error, stdout: result.stdout, stderr: result.stderr };
};
const sources = new Map();
const baselines = [];
const cases = [];
let budget;
let pricing;
const scriptHash = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
const harnessManifest = await Promise.all(['tooling/research/repository-efficiency.mjs', 'tooling/research/repository-cases.mjs', 'tests/fixtures/repository-verification.mjs'].map(async (file) => ({ path: file, sha256: createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex') })));
const report = () => ({ sourceRevision: revision, scriptHash, harnessManifest, model: configuration ? { transport: configuration.transport, model: configuration.model, contextTokens: configuration.contextTokens, outputTokens: configuration.outputTokens } : undefined, pricing, plan, baselines, cases, allowance: budget?.report(), limitations: ['Controlled reintroductions of three observed Buro bugs, not a sample of naturally occurring future tasks.', 'Small repeated solo/team sample on one saved provider; no universal provider or workflow ranking.', 'Existing tests are available to agents; separate host-owned copies of those tests determine acceptance.', 'The verification oracle supplies an isolated shell adapter because macOS rejects nested sandbox-exec in the application integration test.', 'No synthetic conversation history is added; this study does not isolate cache warmth or post-compaction recovery.', 'Dollar estimates use configured rates and are not provider invoices.'] });
const persist = () => fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
  ...report(),
  requests: budget?.requests,
}, null, 2) + '\n');
let configuration;
try {
  for (const fixture of repositoryCases) {
    const source = path.join(output, fixture.id, 'source');
    await extract(source);
    const filename = path.join(source, fixture.files[0]);
    await fs.writeFile(filename, introduceRegression(await fs.readFile(filename, 'utf8'), fixture.mutations));
    await safeGit(['init', '-q'], {
      cwd: source,
    });
    await safeGit(['add', '.'], {
      cwd: source,
    });
    await safeGit(['-c', 'user.name=Research', '-c', 'user.email=research@example.invalid', 'commit', '-qm', fixture.title], {
      cwd: source,
    });
    const original = await oracle(fixture, runtime, fixture.id + '-green');
    const regressed = await oracle(fixture, source, fixture.id + '-red');
    baselines.push({
      fixtureId: fixture.id,
      originalPassed: original.passed,
      regressedPassed: regressed.passed,
      original,
      regressed,
    });
    console.log(JSON.stringify({
      fixtureId: fixture.id,
      originalPassed: original.passed,
      regressedPassed: regressed.passed,
    }));
    if (!original.passed || regressed.passed)
      throw new Error('An oracle did not distinguish the fixed snapshot from its regression. No inference is allowed.');

    sources.set(fixture.id, source);
  }
  if (!Object.hasOwn(flags, 'live')) {
    await persist();
    console.log(JSON.stringify({
      output: path.relative(root, output),
      paid: false,
      baselines: baselines.length,
    }));
  } else {
    pricing = JSON.parse(await fs.readFile(path.resolve(flags.rates), 'utf8'));
    if (!pricing.source || pricing.asOf !== new Date().toISOString().slice(0, 10))
      throw new Error('A dated rate sheet verified for the execution day is required.');

    budget = new ExperimentBudget({
      usd: Number(flags.budget ?? 0.5),
      maxRequests: Number(flags.requests ?? 384),
      rates: pricing.upperRates,
    });
    const db = new DatabaseSync(path.join(root, '.buro/private/state.sqlite'), {
      readOnly: true,
    });
    let connection;
    try {
      connection = db.prepare("SELECT data FROM records WHERE namespace='model-connections'").all().map((row) => JSON.parse(row.data)).find((row) => row.configuration.id === flags.connection);
    } finally { db.close(); }
    if (!connection || !['deepseek', 'openai-compatible'].includes(connection.configuration.transport) || (pricing.model && pricing.model !== connection.configuration.model))
      throw new Error('Choose an existing HTTP connection matching the explicit rate sheet.');

    configuration = { ...connection.configuration, id: 'repository-study', retries: 0, capacity: 2, resourceGroup: 'repository-study', resourceCapacity: 2, contextTokens: 32768, outputTokens: 4096, pricing: pricing.estimateRates };
    const identity = new AsyncLocalStorage();
    for (const entry of plan) {
      const fixture = repositoryCases.find((value) => value.id === entry.fixtureId);
      const directory = path.join(output, entry.label);
      await fs.mkdir(directory, {
        recursive: true,
        mode: 0o700,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 240000);
      const started = performance.now();
      let stopReason;
      let app;
      let commands;
      let receipts;
      const guardedFetch = async (url, options) => {
        const owner = identity.getStore();
        if (!owner)
          throw new Error('Unmetered inference refused.');

        const bytes = Buffer.byteLength(options.body ?? '');
        if (bytes > 196608)
          throw new ProviderFailure('EXPERIMENT_BODY_LIMIT', 'Request body allowance exceeded before dispatch.', {
            outcome: 'not-dispatched',
          });

        let row;
        try {
          row = budget.reserve({
            ...owner,
            label: entry.label,
            bytes,
            contextTokens: configuration.contextTokens,
            outputTokens: configuration.outputTokens,
          });
        } catch (error) {
          stopReason = error.message;
          throw new ProviderFailure('EXPERIMENT_BUDGET_EXHAUSTED', error.message, {
            outcome: 'not-dispatched',
          });
        }
        const before = performance.now();
        try {
          const response = await fetch(url, {
            ...options,
            signal: AbortSignal.any([options.signal, controller.signal]),
          });
          row.httpStatus = response.status;
          const body = await response.text();
          row.status = response.ok ? 'completed' : 'failed';
          return new Response(body, {
            status: response.status,
            headers: response.headers,
          });
        } catch (error) {
          row.status = 'failed';
          throw error;
        } finally { row.wallSeconds = (performance.now() - before) / 1000; }
      };
      const transports = modelTransports({
        fetch: guardedFetch,
      }).map((transport) => ({ ...transport, create(input) {
        const backend = transport.create(input);
        const complete = backend.complete.bind(backend);
        backend.complete = (request) => identity.run({
          requestId: request.requestId,
          sessionId: request.sessionId,
        }, async () => {
          const result = await complete(request);
          const rows = budget.requests.filter((row) => row.requestId === request.requestId);
          if (rows.length === 1)
            budget.settle(rows[0], result.usage);

          return result;
        });
        return backend;
      } }));
      try {
        app = await createApplication({
          directory: path.join(directory, 'data'),
          transports,
        });
        const privatePaths = [...protectedPaths, path.join(directory, 'data/private'), path.join(directory, 'verification.sqlite')];
        commands = new SandboxedCommands({
          sandbox: new NativeSandbox({
            readPaths: [path.join(root, 'node_modules')],
            privatePaths,
          }),
        });
        receipts = new SqliteStorage({
          filename: path.join(directory, 'verification.sqlite'),
        });
        const offline = { run: (input) => commands.run({
          ...input,
          allowNetwork: false,
        }), close: async () => {} };
        for (const tool of [...fileTools({
          commands: offline,
          projects: app.projects,
        }), ...commandTools({
          commands: offline,
          projects: app.projects,
        }), ...verificationTools({
          store: receipts.records('verifications'),
          commands: offline,
          projects: app.projects,
        })])
          app.tools.register(tool);
        await app.modelConfigurations.save({
          configuration,
          apiKey: connection.apiKey,
          default: true,
        });
        await app.settings.update({
          review: { enabled: false },
        });
        const connected = await app.projects.connect({
          root: sources.get(fixture.id),
        });
        if (!connected.ok)
          throw new Error(connected.error);

        const task = await app.tasks.create({
          projectId: connected.project.id,
          title: fixture.title,
          description: fixture.description + '\nOnly edit ' + fixture.files.join(', ') + ', and optionally add tests/integration/solution-' + fixture.id + '.test.ts. Dependencies are installed. Use focused local checks. No network, dependency changes, commits or changes to existing tests. Report changed paths, verification and unresolved issues.',
        });
        const mode = entry.mode === 'solo' ? 'Implement directly without delegation.' : 'Use one collaborator to implement directly without nested delegation. Give it a concise assignment and paths. Wait for it, inspect its changes, assess its check evidence and complete any necessary independent review. Do not start another collaborator.';
        const run = await app.runs.start({
          taskId: task.id,
          options: { modelId: configuration.id, budget: { maxRequests: 32, maxCostUsd: 0.1 }, instructions: mode + ' Use work_read to recover existing progress and work_update to save concise remaining questions and evidence when useful. Explain what new evidence any additional check will resolve. Finish when the requested behavior is established.' },
        });
        if (!run.ok)
          throw new Error(run.error);

        if (await fs.realpath(path.join(run.run.workspace, 'node_modules')) !== await fs.realpath(path.join(root, 'node_modules')))
          throw new Error('The isolated workspace did not inherit the expected read-only dependencies.');

        controller.signal.addEventListener('abort', () => app.runs.cancel({
          id: run.run.id,
        }), {
          once: true,
        });
        if (controller.signal.aborted)
          app.runs.cancel({
            id: run.run.id,
          });

        const finished = await app.runs.wait({
          id: run.run.id,
        });
        const verification = await oracle(fixture, finished.workspace, entry.label + '-result');
        const changes = await app.results.inspect({
          runId: finished.id,
        });
        const allowedFilesOnly = changes.ok && changes.files.every((file) => fixture.files.includes(file.path) || file.path === 'tests/integration/solution-' + fixture.id + '.test.ts');
        const ledger = await app.usage.summary({
          runId: finished.id,
          includePrevious: true,
        });
        const analysis = analyzeTeam(path.join(directory, 'data/private/state.sqlite'));
        cases.push({
          ...entry,
          status: finished.status,
          error: finished.error,
          passed: finished.status === 'completed' && verification.passed && allowedFilesOnly,
          filesPassed: verification.passed && allowedFilesOnly,
          allowedFilesOnly,
          changedPaths: changes.files?.map((file) => file.path),
          verification,
          wallSeconds: (performance.now() - started) / 1000,
          ledger: { ...ledger, runIds: undefined },
          stopReason,
          analysis,
        });
        console.log(JSON.stringify({
          label: entry.label,
          status: finished.status,
          passed: cases.at(-1).passed,
          requests: ledger.attempts,
          estimatedCost: ledger.estimatedCost,
          wallSeconds: cases.at(-1).wallSeconds,
          stopReason,
        }));
      } finally {
        clearTimeout(timer);
        await app?.close();
        await commands?.close();
        await receipts?.close();
        await persist();
      }
      if (stopReason || budget.requests.length >= budget.maxRequests)
        break;
    }
    await persist();
    console.log(JSON.stringify({
      output: path.relative(root, output),
      cases: cases.length,
      allowance: budget.report(),
    }));
  }
} finally {
  await oracleCommands.close();
  await persist();
}
