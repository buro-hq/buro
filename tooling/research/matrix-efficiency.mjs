import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createApplication } from '../../modules/application/create-application.ts';
import { modelTransports } from '../../modules/models/transports.ts';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { efficiencyFixtures, completedHistory, verifyFixture } from './efficiency-fixtures.mjs';
import { ExperimentBudget } from './experiment-budget.mjs';
import { analyzeTeam } from './analyze-team.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const flags = Object.fromEntries(process.argv.slice(2).map((value) => value.replace(/^--/, '').split(/=(.*)/s, 2)));
const repeats = Number(flags.repeats ?? 2);
if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10)
  throw new Error('repeats must be 1..10.');

const plan = [];
for (let repeat = 0; repeat < repeats; repeat++) {
  const fixtures = repeat % 2 ? [...efficiencyFixtures].reverse() : efficiencyFixtures;
  for (const fixture of fixtures)
    for (const history of repeat % 2 ? ['long', 'short'] : ['short', 'long'])
      for (const mode of (repeat + (history === 'long' ? 1 : 0)) % 2 ? ['team', 'solo'] : ['solo', 'team'])
        plan.push({
          label: `${fixture.id}-${history}-${mode}-${repeat + 1}`,
          fixtureId: fixture.id,
          history,
          mode,
          repeat: repeat + 1,
        });
}
if (Object.hasOwn(flags, 'team-probes'))
  for (const fixture of efficiencyFixtures)
    plan.push({
      label: `${fixture.id}-long-team-two-1`,
      fixtureId: fixture.id,
      history: 'long',
      mode: 'team',
      teamWidth: 2,
      repeat: 1,
    });

if (flags.only) {
  const labels = new Set(flags.only.split(','));
  const selected = plan.filter((entry) => labels.has(entry.label));
  if (selected.length !== labels.size)
    throw new Error('Every --only label must exist in the generated plan.');

  plan.splice(0, plan.length, ...selected);
}

if (!Object.hasOwn(flags, 'live')) {
  console.log(JSON.stringify({
    paid: false,
    note: 'Plan only. --live requires --connection and --rates JSON; no model, database or network is opened here.',
    cases: plan,
  }, null, 2));
  process.exit(0);
}

if (!flags.connection || !flags.rates)
  throw new Error('Live execution requires an explicit saved connection ID and a JSON file containing upperRates, estimateRates and source.');

const pricing = JSON.parse(await fs.readFile(path.resolve(flags.rates), 'utf8'));
if (!pricing.source || !pricing.asOf)
  throw new Error('Rate provenance is required.');

const budget = new ExperimentBudget({
  usd: Number(flags.budget ?? 0.5),
  maxRequests: Number(flags.requests ?? 192),
  rates: pricing.upperRates,
});
const output = path.resolve(root, flags.output ?? `artifacts/efficiency-matrix-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await fs.mkdir(output, {
  recursive: false,
  mode: 0o700,
});
const db = new DatabaseSync(path.join(root, '.buro/private/state.sqlite'), {
  readOnly: true,
});
let connection;
try {
  connection = db.prepare("SELECT data FROM records WHERE namespace='model-connections'").all().map((row) => JSON.parse(row.data)).find((row) => row.configuration.id === flags.connection);
} finally { db.close(); }
if (!connection)
  throw new Error('Saved connection not found.');

if (pricing.model && pricing.model !== connection.configuration.model)
  throw new Error('The rate sheet names a different model.');

if (!['deepseek', 'openai-compatible', 'ollama'].includes(connection.configuration.transport))
  throw new Error('This HTTP allowance cannot bound native provider dispatch; choose an HTTP connection.');

const contextTokens = Number(flags.context ?? 8192);
const bodyBytes = Number(flags['body-bytes'] ?? 98304);
if (!Number.isSafeInteger(contextTokens) || contextTokens < 4096 || contextTokens > 131072 || !Number.isSafeInteger(bodyBytes) || bodyBytes <= 0)
  throw new Error('Invalid context or request-body allowance.');

const configuration = { ...connection.configuration, id: 'matrix', retries: 0, capacity: 1, resourceGroup: 'matrix', resourceCapacity: 1, contextTokens, outputTokens: 2048, pricing: pricing.estimateRates };
const applicationBudget = flags['application-budget'] || flags['application-requests'] ? { maxCostUsd: Number(flags['application-budget'] ?? 0.02), maxRequests: Number(flags['application-requests'] ?? 24) } : undefined;
const context = new AsyncLocalStorage();
const cases = [];
const runtimeFiles = async (directory) => {
  const files = [];
  for (const entry of await fs.readdir(directory, {
    withFileTypes: true,
  })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory())
      files.push(...await runtimeFiles(filename));
    else if (/\.(ts|mjs|cjs|json)$/.test(entry.name))
      files.push(filename);
  }
  return files;
};
const manifest = [];
for (const directory of ['modules', 'agent', 'shared', 'tooling/research'])
  for (const filename of await runtimeFiles(path.join(root, directory)))
    manifest.push({
      path: path.relative(root, filename),
      sha256: createHash('sha256').update(await fs.readFile(filename)).digest('hex'),
    });
for (const file of ['package.json', 'scripts/fixtures/ready-queue.json'])
  manifest.push({
    path: file,
    sha256: createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex'),
  });
const runtimeManifestHash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
for (const file of manifest) {
  const destination = path.join(output, 'runtime', file.path);
  await fs.mkdir(path.dirname(destination), {
    recursive: true,
  });
  await fs.copyFile(path.join(root, file.path), destination);
}
await fs.symlink(path.join(root, 'node_modules'), path.join(output, 'runtime/node_modules'), 'dir');
const report = () => ({
  measuredAt: new Date().toISOString(),
  runtimeManifestHash,
  model: { transport: configuration.transport, model: configuration.model, contextTokens: configuration.contextTokens, outputTokens: configuration.outputTokens },
  pricing,
  applicationBudget,
  bodyBytes,
  allowance: budget.report(),
  plan,
  cases,
  limitations: ['Two synthetic coding contracts; completed long history is seeded explicitly and is not a naturally accumulated production workload.', 'Counterbalanced order does not isolate cache warmth or model randomness.', 'No baseline speedup is inferred from this current-runtime matrix.', 'Dollar estimates and conservative reservations are not a provider invoice or application-wide spending limit.'],
});
const persist = async () => fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
  ...report(),
  runtimeManifest: manifest,
  requests: budget.requests,
}, null, 2) + '\n');
for (const entry of plan) {
  const fixture = efficiencyFixtures.find((item) => item.id === entry.fixtureId);
  const directory = path.join(output, entry.label);
  const source = path.join(directory, 'source');
  await fs.mkdir(source, {
    recursive: true,
  });
  for (const [filename, content] of Object.entries(fixture.files)) {
    await fs.mkdir(path.dirname(path.join(source, filename)), {
      recursive: true,
    });
    await fs.writeFile(path.join(source, filename), content);
  }
  await safeGit(['init', '-q'], {
    cwd: source,
  });
  await safeGit(['add', '.'], {
    cwd: source,
  });
  await safeGit(['-c', 'user.name=Validation', '-c', 'user.email=validation@example.invalid', 'commit', '-qm', 'Fixture'], {
    cwd: source,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  const started = performance.now();
  let app;
  let stopReason;
  const guardedFetch = async (url, input) => {
    const identity = context.getStore();
    if (!identity)
      throw new Error('Unmetered request refused.');

    const bytes = Buffer.byteLength(input.body ?? '');
    if (bytes > bodyBytes || budget.requests.filter((row) => row.label === entry.label).length >= 24) {
      stopReason = 'Local per-case request or body-size allowance reached before HTTP dispatch.';
      throw new Error(stopReason);
    }

    let row;
    try {
      row = budget.reserve({
        ...identity,
        label: entry.label,
        bytes,
        outputTokens: configuration.outputTokens,
        contextTokens: configuration.contextTokens,
      });
    } catch (error) {
      stopReason = error.message;
      throw error;
    }
    const before = performance.now();
    try {
      const response = await fetch(url, {
        ...input,
        signal: AbortSignal.any([input.signal, controller.signal]),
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
  }).map((transport) => ({
    ...transport,
    create(input) {
      const backend = transport.create(input);
      const complete = backend.complete.bind(backend);
      backend.complete = (request) => context.run({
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
    },
  }));
  const commands = new SandboxedCommands({
    privatePaths: [path.join(directory, 'data/private'), path.join(root, '.buro/private')],
  });
  try {
    app = await createApplication({
      directory: path.join(directory, 'data'),
      transports,
    });
    const create = app.sessions.create.bind(app.sessions);
    if (entry.history === 'long')
      app.sessions.create = (input) => create({
        ...input,
        ...(!input.parentId ? { messages: completedHistory() } : {}),
      });

    await app.modelConfigurations.save({
      configuration,
      apiKey: connection.apiKey,
      default: true,
    });
    await app.settings.update({
      review: { enabled: false },
    });
    const project = await app.projects.connect({
      root: source,
    });
    const task = await app.tasks.create({
      projectId: project.project.id,
      title: fixture.title,
      description: fixture.description,
    });
    const run = await app.runs.start({
      taskId: task.id,
      options: { modelId: 'matrix', ...(applicationBudget ? { budget: applicationBudget } : {}), instructions: entry.teamWidth === 2
        ? `Use two collaborators for distinct implementation work with disjoint file ownership. Permitted paths: ${fixture.allowedFiles.join(', ')}. Assign the ownership explicitly, pass the task contract and relevant facts concisely, and ask them to implement directly without nested delegation. Wait for both, inspect their combined changes and use appropriate verification. Recover existing session IDs with session_status if needed. Finish with a concise result.`
        : entry.mode === 'solo'
          ? 'Implement this task directly without delegation. Use appropriate focused checks and finish with a concise result.'
          : 'Delegate implementation once with a concise assignment and relevant paths. The implementer should work directly, return changed paths, check receipts and unresolved issues. Then inspect the diff, use existing current verification receipts when appropriate, perform any additional checks needed and finish with a concise result.' },
    });
    controller.signal.addEventListener('abort', () => app.runs.cancel({
      id: run.run.id,
    }), {
      once: true,
    });
    const finished = await app.runs.wait({
      id: run.run.id,
    });
    const wallSeconds = (performance.now() - started) / 1000;
    const verification = await verifyFixture({
      workspace: finished.workspace,
      commands,
      fixture,
    });
    const changes = await app.results.inspect({
      runId: finished.id,
    });
    const allowedFilesOnly = changes.files.every((file) => fixture.allowedFiles.includes(file.path));
    const ledger = await app.usage.summary({
      runId: finished.id,
      includePrevious: true,
    });
    const analysis = analyzeTeam(path.join(directory, 'data/private/state.sqlite'));
    cases.push({
      ...entry,
      status: finished.status,
      ...(finished.error ? { runError: finished.error } : {}),
      wallSeconds,
      requests: budget.requests.filter((row) => row.label === entry.label).length,
      verification,
      allowedFilesOnly,
      filesPassed: verification.passed === verification.total && allowedFilesOnly,
      passed: finished.status === 'completed' && verification.passed === verification.total && allowedFilesOnly,
      ...(stopReason ? { stopReason } : {}),
      ledger: { ...ledger, runIds: undefined },
      analysis,
    });
    console.log(JSON.stringify({
      label: entry.label,
      status: finished.status,
      passed: cases.at(-1).passed,
      requests: cases.at(-1).requests,
      compactions: analysis.sessions.reduce((sum, session) => sum + session.compactions, 0),
      wallSeconds,
      estimatedCost: ledger.estimatedCost,
      stopReason,
    }));
  } finally {
    clearTimeout(timer);
    await app?.close();
    await commands.close();
    await persist();
  }
  if (stopReason?.includes('spending allowance') || budget.requests.length >= budget.maxRequests)
    break;
}
await fs.writeFile(path.join(output, 'summary.json'), JSON.stringify(report(), null, 2) + '\n');
console.log(JSON.stringify({
  output: path.relative(root, output),
  cases: cases.length,
  allowance: budget.report(),
}));
