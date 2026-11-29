import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { archivedRuntime } from './runtime.mjs';
import { createApplication } from '../../modules/application/create-application.ts';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import fixture from '../../scripts/fixtures/ready-queue.json' with { type: 'json' };

/** Explicit live check: existing official credential, isolated fixtures, bounded physical dispatches. */
if (!process.argv.includes('--live'))
  throw new Error('Pass --live to authorize this bounded paid validation.');

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = path.join(root, 'artifacts/agent-efficiency-live-2026-11-28');
await fs.mkdir(output, {
  recursive: true,
  mode: 0o700,
});
const database = new DatabaseSync(path.join(root, '.buro/private/state.sqlite'), {
  readOnly: true,
});
const connections = database.prepare("SELECT data FROM records WHERE namespace='model-connections'").all().map((row) => JSON.parse(row.data));
database.close();
const credential = connections.find((row) => row.configuration.transport === 'deepseek' && /^https:\/\/api\.deepseek\.com\/?$/.test(row.configuration.endpoint) && row.apiKey);
if (!credential)
  throw new Error('No saved official DeepSeek connection is available.');

const revision = (await safeGit(['rev-parse', 'HEAD'], {
  cwd: root,
})).stdout.trim();
const baselineRoot = await archivedRuntime({
  repo: root,
  revision,
  directory: output,
});
const baseline = await import(pathToFileURL(path.join(baselineRoot, 'modules/application/create-application.ts')).href);
const peak = { inputPerMillion: 0.3, cachedInputPerMillion: 0.006, outputPerMillion: 1.2 };
const offPeak = { inputPerMillion: 0.15, cachedInputPerMillion: 0.003, outputPerMillion: 0.6 };
const budgetUsd = 0.5;
const maxPhysicalRequests = 24;
let allocatedUsd = 0;
const requests = [];
const cases = [];
const cost = (usage, rates) => usage
  ? ((usage.prompt_cache_miss_tokens ?? usage.prompt_tokens - (usage.prompt_cache_hit_tokens ?? 0)) * rates.inputPerMillion + (usage.prompt_cache_hit_tokens ?? 0) * rates.cachedInputPerMillion + usage.completion_tokens * rates.outputPerMillion) / 1e6
  : undefined;
const publicCases = fixture.publicCases;
const holdoutCases = fixture.holdoutCases;
const verify = async ({ workspace, commands, checks }) => {
  const oracle = `
import {readFileSync,writeSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const parse=JSON.parse.bind(JSON), stringify=JSON.stringify.bind(JSON), freeze=Object.freeze;
const request=parse(readFileSync(0,'utf8'));
function frozen(value){if(value&&typeof value==='object'){for(const child of Object.values(value))frozen(child);freeze(value);}return value;}
frozen(request.inputs);
const {priorityOf}=await import(pathToFileURL(process.argv[1]+'/src/priority.mjs').href);
const {selectReady}=await import(pathToFileURL(process.argv[1]+'/src/queue.mjs').href);
const rows=[];
for(const input of request.inputs){const before=stringify(input);try{const value=Object.hasOwn(input,'task')?priorityOf(input.task):Array.from(selectReady(input.tasks,input.done),task=>task.id);rows.push({value,unchanged:stringify(input)===before});}catch{rows.push({error:true});}}
writeSync(1,stringify(rows));
`;
  const inputs = checks.map((check) => {
    const value = { ...check };
    delete value.name;
    delete value.expected;
    return value;
  });
  const outcome = await commands.run({
    workspace,
    source: workspace,
    argv: [process.execPath, '--input-type=module', '-e', oracle, workspace],
    stdin: JSON.stringify({
      inputs,
    }),
    readOnly: true,
    allowNetwork: false,
    signal: AbortSignal.timeout(15000),
  });
  if (outcome.exitCode !== 0)
    return { passed: 0, total: checks.length, error: outcome.error ?? outcome.stderr };

  try {
    const rows = JSON.parse(outcome.stdout);
    return { passed: checks.filter((check, index) => rows[index]?.unchanged && JSON.stringify(rows[index]?.value) === JSON.stringify(check.expected)).length, total: checks.length };
  } catch { return { passed: 0, total: checks.length, error: 'Invalid independent verification output' }; }
};
for (const [label, factory, delegation] of [
  ['baseline-solo', baseline.createApplication, false],
  ['current-solo', createApplication, false],
  ['current-collaborator', createApplication, true],
]) {
  let stopReason;
  const directory = path.join(output, label);
  await fs.mkdir(directory, {
    recursive: true,
  });
  const source = path.join(directory, 'source');
  await fs.mkdir(source);
  for (const [file, content] of Object.entries(fixture.files)) {
    await fs.mkdir(path.dirname(path.join(source, file)), {
      recursive: true,
    });
    await fs.writeFile(path.join(source, file), content);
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
  const timer = setTimeout(() => controller.abort(), 120000);
  let app;
  const commands = new SandboxedCommands({
    privatePaths: [path.join(directory, 'data/private'), path.join(root, '.buro/private')],
  });
  const started = performance.now();
  try {
    app = await factory({
      directory: path.join(directory, 'data'),
      fetch: async (url, input) => {
        const body = JSON.parse(input.body);
        const bytes = Buffer.byteLength(input.body);
        // Reserve at peak rates, with one input token per serialized byte plus 8K protocol margin.
        const reserve = ((bytes + 8192) * peak.inputPerMillion + body.max_tokens * peak.outputPerMillion) / 1e6;
        if (bytes > 65536 || requests.length >= maxPhysicalRequests || requests.filter((row) => row.label === label).length >= 12 || allocatedUsd + reserve > budgetUsd) {
          stopReason = 'Local request-size, physical request or conservative spending allowance reached before HTTP dispatch.';
          throw new Error(stopReason);
        }

        allocatedUsd += reserve;
        const row = { label, sentAt: new Date().toISOString(), inputBytes: bytes, reservedUsdAtPeak: reserve, status: 'running' };
        requests.push(row);
        const before = performance.now();
        try {
          const response = await fetch(url, {
            ...input,
            signal: AbortSignal.any([input.signal, controller.signal]),
          });
          row.httpStatus = response.status;
          const text = await response.text();
          for (const line of text.split('\n')) {
            if (!line.startsWith('data:') || line.includes('[DONE]'))
              continue;

            try {
              const chunk = JSON.parse(line.slice(5));
              if (chunk.usage)
                row.usage = chunk.usage;
            } catch { /* Usage remains unknown when absent or unparseable. */ }
          }
          row.status = response.ok ? 'completed' : 'failed';
          row.estimatedUsdAtPeak = cost(row.usage, peak);
          row.estimatedUsdOffPeak = cost(row.usage, offPeak);
          return new Response(text, {
            status: response.status,
            headers: response.headers,
          });
        } catch (error) {
          row.status = 'failed';
          throw error;
        } finally {
          row.wallSeconds = (performance.now() - before) / 1000;
        }
      },
    });
    await app.modelConfigurations.save({
      configuration: { id: 'validation', name: 'Validation', model: 'deepseek-flash', transport: 'deepseek', endpoint: 'https://api.deepseek.com', local: false, contextTokens: 32768, outputTokens: 8192, thinking: true, reasoningEffort: 'high', retries: 0, capacity: 1, pricing: offPeak },
      apiKey: credential.apiKey,
      default: true,
    });
    await app.settings.update({
      instructions: 'Complete the task in this workspace. Preserve APIs and inputs. Observe files and verify edits. Avoid repeating unchanged checks, pass observed facts and paths to collaborators. No network or extra dependencies.',
      review: { enabled: false },
    });
    const project = await app.projects.connect({
      root: source,
    });
    const task = await app.tasks.create({
      projectId: project.project.id,
      title: fixture.task.title,
      description: fixture.task.body + '\n' + fixture.task.criteria,
    });
    const run = await app.runs.start({
      taskId: task.id,
      options: { modelId: 'validation', instructions: delegation ? 'Delegate implementation once to a collaborator, giving it direct implementation instructions and relevant paths. Read its result, inspect the files and verify the result yourself. Do not pass these coordination rules to the implementer.' : 'Implement this small task directly; do not delegate.' },
    });
    const stop = () => app.runs.cancel({
      id: run.run.id,
    });
    controller.signal.addEventListener('abort', stop, {
      once: true,
    });
    const finished = await app.runs.wait({
      id: run.run.id,
    });
    const verification = await verify({
      workspace: finished.workspace,
      commands,
      checks: [...publicCases, ...holdoutCases],
    });
    const changes = await app.results.inspect({
      runId: finished.id,
    });
    const allowedFilesOnly = changes.files.every((file) => ['src/priority.mjs', 'src/queue.mjs'].includes(file.path));
    const sessions = await app.sessions.list({
      runId: finished.id,
    });
    const rows = requests.filter((row) => row.label === label);
    cases.push({
      label,
      status: finished.status,
      error: finished.error,
      wallSeconds: (performance.now() - started) / 1000,
      requests: rows.length,
      sessions: sessions.length,
      verification,
      allowedFilesOnly,
      filesPassed: verification.passed === verification.total && allowedFilesOnly,
      passed: finished.status === 'completed' && verification.passed === verification.total && allowedFilesOnly,
      stopReason,
      inputTokens: rows.reduce((sum, row) => sum + (row.usage?.prompt_tokens ?? 0), 0),
      cachedInputTokens: rows.reduce((sum, row) => sum + (row.usage?.prompt_cache_hit_tokens ?? 0), 0),
      outputTokens: rows.reduce((sum, row) => sum + (row.usage?.completion_tokens ?? 0), 0),
      estimatedUsdAtPeak: rows.reduce((sum, row) => sum + (row.estimatedUsdAtPeak ?? 0), 0),
      estimatedUsdOffPeak: rows.reduce((sum, row) => sum + (row.estimatedUsdOffPeak ?? 0), 0),
      unknownUsageRequests: rows.filter((row) => !row.usage).length,
      ledger: app.usage
        ? await app.usage.summary({
            runId: finished.id,
            includePrevious: true,
          })
        : undefined,
    });
    console.log(JSON.stringify(cases.at(-1)));
  } finally {
    clearTimeout(timer);
    await app?.close();
    await commands.close();
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
      measuredOn: '2026-11-28',
      baselineRevision: revision,
      currentRuntimeHasUncommittedChanges: true,
      fixtureHash: createHash('sha256').update(JSON.stringify(fixture)).digest('hex'),
      model: 'deepseek-flash',
      budgetUsd,
      maxPhysicalRequests,
      allocatedUsdAtPeak: allocatedUsd,
      realPhysicalRequests: requests.length,
      pricingSource: 'https://api-docs.deepseek.com/quick_start/pricing/',
      cases,
      requests,
    }, null, 2));
  }
}
