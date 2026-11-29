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
import { archivedRuntime } from './runtime.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const flags = Object.fromEntries(process.argv.slice(2).map((value) => value.replace(/^--/, '').split(/=(.*)/s, 2)));
const selected = repositoryCases.filter((fixture) => ['connection-admission', 'verification-fail-fast'].includes(fixture.id));
const plan = selected.flatMap((fixture, index) => ['solo', 'team'].flatMap((mode, modeIndex) => ((index + modeIndex) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']).map((arm) => ({ label: `${fixture.id}-${mode}-${arm}`, fixtureId: fixture.id, mode, arm }))));
if (!Object.hasOwn(flags, 'live') && !Object.hasOwn(flags, 'prepare')) {
  console.log(JSON.stringify({
    paid: false,
    note: 'Plan only. --prepare checks regression oracles without inference. --live requires --connection, --rates, --source, --baseline and --candidate. Shared experiment ceiling is USD 0.25 and 160 physical requests.',
    plan,
  }, null, 2));
  process.exit(0);
}

if (!flags.source || !flags.baseline || !flags.candidate || (Object.hasOwn(flags, 'live') && (!flags.connection || !flags.rates)))
  throw new Error('Immutable source, baseline and candidate revisions are required; live runs also need an explicit connection and dated rates.');

const revision = (await safeGit(['rev-parse', '--verify', flags.source + '^{commit}'], {
  cwd: root,
})).stdout.trim();
const output = path.resolve(root, flags.output ?? `artifacts/completion-efficiency-${new Date().toISOString().replace(/[:.]/g, '-')}`);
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

const [{ SandboxedCommands }, { NativeSandbox }] = await Promise.all([
  load('modules/commands/sandboxed-commands.ts'),
  load('modules/commands/native-sandbox.ts'),
]);
const runtimes = new Map();
for (const name of ['baseline', 'candidate']) {
  const resolved = (await safeGit(['rev-parse', '--verify', flags[name] + '^{commit}'], {
    cwd: root,
  })).stdout.trim();
  const directory = path.join(output, 'arms', name);
  const runtimeRoot = await archivedRuntime({
    repo: root,
    revision: resolved,
    directory,
  });
  const [{ createApplication }, { modelTransports }, { ProviderFailure }] = await Promise.all(['modules/application/create-application.ts', 'modules/models/transports.ts', 'agent/contracts/provider-errors.ts'].map((file) => import(pathToFileURL(path.join(runtimeRoot, file)).href)));
  runtimes.set(name, {
    revision: resolved,
    createApplication,
    modelTransports,
    ProviderFailure,
  });
}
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
const harnessManifest = await Promise.all(['tooling/research/completion-efficiency.mjs', 'tooling/research/repository-cases.mjs', 'tooling/research/experiment-budget.mjs', 'tooling/research/analyze-team.mjs', 'tooling/research/runtime.mjs', 'tests/fixtures/repository-verification.mjs'].map(async (file) => ({ path: file, sha256: createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex') })));
const report = () => ({ sourceRevision: revision, protocol: { sharedRequestLimit: 20, perCaseCostUsd: 0.06, experimentCostUsd: 0.25, physicalRequestLimit: 160, timeoutSeconds: 180, retries: 0 }, runtimeRevisions: Object.fromEntries([...runtimes].map(([name, value]) => [name, value.revision])), scriptHash, harnessManifest, model: configuration ? { transport: configuration.transport, model: configuration.model, contextTokens: configuration.contextTokens, outputTokens: configuration.outputTokens, thinking: configuration.thinking } : undefined, pricing, plan, baselines, cases, allowance: budget?.report(), limitations: ['Two controlled reintroductions of observed Buro bugs in one frozen source snapshot; not naturally occurring new tasks.', 'Eight planned cases, one per fixture/mode/arm, with counterbalanced arm order. No statistical, provider or workflow ranking follows.', 'Existing tests are available to agents; separate host-owned copies of those tests determine acceptance.', 'The verification oracle supplies an isolated shell adapter because macOS rejects nested sandbox-exec in the application integration test.', 'No synthetic conversation history is added; this study does not isolate cache warmth or post-compaction recovery.', 'Dollar estimates use configured rates and are not provider invoices.'] });
let writes = Promise.resolve();
const persist = () => {
  const text = JSON.stringify({
    ...report(),
    requests: budget?.requests,
  }, null, 2) + '\n';
  const pending = writes.then(async () => {
    const temporary = path.join(output, 'report.pending.json');
    await fs.writeFile(temporary, text, {
      mode: 0o600,
    });
    await fs.rename(temporary, path.join(output, 'report.json'));
  });
  writes = pending.catch(() => {});
  return pending;
};

let configuration;
try {
  const qualityControl = await oracleCommands.run({
    workspace: runtime,
    argv: ['npm', 'run', 'typecheck'],
    allowNetwork: false,
    timeoutMs: 60000,
    maxOutputBytes: 12000,
    signal: AbortSignal.timeout(65000),
  });
  baselines.push({
    fixtureId: 'source-types',
    passed: qualityControl.exitCode === 0 && !qualityControl.error && !qualityControl.interrupted,
    result: qualityControl,
  });
  if (!baselines.at(-1).passed)
    throw new Error('The unmodified source failed its type control. No inference is allowed.');

  for (const fixture of selected) {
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
      usd: 0.25,
      maxRequests: 160,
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

    configuration = { ...connection.configuration, thinking: true, id: 'repository-study', retries: 0, capacity: 2, resourceGroup: 'repository-study', resourceCapacity: 2, contextTokens: 32768, outputTokens: 4096, pricing: pricing.estimateRates };
    const identity = new AsyncLocalStorage();
    for (const entry of plan) {
      const { createApplication, modelTransports, ProviderFailure } = runtimes.get(entry.arm);
      const fixture = repositoryCases.find((value) => value.id === entry.fixtureId);
      const directory = path.join(output, entry.label);
      await fs.mkdir(directory, {
        recursive: true,
        mode: 0o700,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180000);
      const started = performance.now();
      let stopReason;
      let app;
      let commands;
      const guardedFetch = async (url, options) => {
        const owner = identity.getStore();
        if (!owner)
          throw new Error('Unmetered inference refused.');

        const wire = JSON.parse(options.body);
        if (wire.model !== configuration.model || wire.max_tokens !== configuration.outputTokens || (configuration.transport === 'deepseek' && wire.thinking?.type !== 'enabled'))
          throw new ProviderFailure('EXPERIMENT_PROTOCOL_MISMATCH', 'The request does not match the declared thinking/model/output protocol.', {
            outcome: 'not-dispatched',
          });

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
            thinking: wire.thinking?.type,
            model: wire.model,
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
        try {
          await persist();
        } catch {
          stopReason = 'Experiment journal is unavailable. No request was dispatched.';
          throw new ProviderFailure('EXPERIMENT_JOURNAL_UNAVAILABLE', stopReason, {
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
        } finally {
          row.wallSeconds = (performance.now() - before) / 1000;
          await persist();
        }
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
          const settle = async (usage) => {
            const rows = budget.requests.filter((row) => row.requestId === request.requestId);
            if (rows.length === 1 && usage)
              budget.settle(rows[0], usage);

            await persist();
          };
          const result = await complete({
            ...request,
            onAttempt: async (attempt) => {
              await settle(attempt.usage);
              await request.onAttempt?.(attempt);
            },
          });
          await settle(result.usage);
          return result;
        });
        return backend;
      } }));
      try {
        const privatePaths = [...protectedPaths, path.join(directory, 'data/private')];
        commands = new SandboxedCommands({
          sandbox: new NativeSandbox({
            readPaths: [path.join(root, 'node_modules')],
            privatePaths,
          }),
        });
        const offline = { run: (input) => commands.run({
          ...input,
          allowNetwork: false,
        }), close: () => commands.close() };
        app = await createApplication({
          directory: path.join(directory, 'data'),
          transports,
          commands: offline,
        });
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
          options: { modelId: configuration.id, budget: { maxRequests: 20, maxCostUsd: 0.06 }, instructions: mode + ' Complete the stated task and report observed checks and remaining limitations.' },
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
        const executionSeconds = (performance.now() - started) / 1000;
        const verification = await oracle(fixture, finished.workspace, entry.label + '-result');
        const changes = await app.results.inspect({
          runId: finished.id,
        });
        const allowedFilesOnly = changes.ok && changes.files.every((file) => fixture.files.includes(file.path) || file.path === 'tests/integration/solution-' + fixture.id + '.test.ts');
        const checksStarted = performance.now();
        const qaCommand = async (argv) => {
          const result = await oracleCommands.run({
            workspace: finished.workspace,
            argv,
            allowNetwork: false,
            timeoutMs: 60000,
            maxOutputBytes: 12000,
            signal: AbortSignal.timeout(65000),
          });
          return { passed: result.exitCode === 0 && !result.error && !result.interrupted, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, error: result.error };
        };
        const types = await qaCommand(['npm', 'run', 'typecheck']);
        const lintFiles = [...fixture.files, ...(changes.files?.filter((file) => file.path === 'tests/integration/solution-' + fixture.id + '.test.ts').map((file) => file.path) ?? [])];
        const lint = await qaCommand([path.join(root, 'node_modules/.bin/eslint'), ...lintFiles]);
        const qa = { types, lint, wallSeconds: (performance.now() - checksStarted) / 1000 };
        const ledger = await app.usage.summary({
          runId: finished.id,
          includePrevious: true,
        });
        const analysis = analyzeTeam(path.join(directory, 'data/private/state.sqlite'));
        cases.push({
          ...entry,
          status: finished.status,
          error: finished.error,
          passed: finished.status === 'completed' && verification.passed && allowedFilesOnly && types.passed && lint.passed,
          qa,
          filesPassed: verification.passed && allowedFilesOnly,
          allowedFilesOnly,
          changedPaths: changes.files?.map((file) => file.path),
          verification,
          wallSeconds: (performance.now() - started) / 1000,
          executionSeconds,
          ledger: { ...ledger, runIds: undefined },
          stopReason,
          analysis,
          assignmentShapeMatched: analysis.directCollaborators === (entry.mode === 'team' ? 1 : 0) && analysis.nestedCollaborators === 0,
          physicalRequests: budget.requests.filter((row) => row.label === entry.label).length,
        });
        console.log(JSON.stringify({
          label: entry.label,
          status: finished.status,
          passed: cases.at(-1).passed,
          filesPassed: cases.at(-1).filesPassed,
          typesPassed: types.passed,
          lintPassed: lint.passed,
          requests: ledger.attempts,
          estimatedCost: ledger.estimatedCost,
          wallSeconds: cases.at(-1).wallSeconds,
          stopReason,
        }));
      } finally {
        clearTimeout(timer);
        await app?.close();
        if (!app)
          await commands?.close();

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
