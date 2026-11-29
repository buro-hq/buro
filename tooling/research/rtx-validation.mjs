import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isIP } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { safeGit } from '../../modules/repositories/git.ts';
import { archivedRuntime } from './runtime.mjs';
import { repositoryCases, introduceRegression } from './repository-cases.mjs';
import { analyzeTeam } from './analyze-team.mjs';
import { llamaCppTransport, llamaCppTiming } from './llama-cpp-profile.mjs';
import { actionCases, actionVerdict } from './action-cases.mjs';
import { workflowCases, workflowVerdict } from './workflow-cases.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const flags = Object.fromEntries(process.argv.slice(2).map((value) => value.replace(/^--/, '').split(/=(.*)/s, 2)));
const transportId = flags.transport ?? 'ollama';
if (!['ollama', 'llama-cpp'].includes(transportId))
  throw new Error('Select ollama or the pinned llama-cpp profile.');

const native = transportId === 'llama-cpp';
const suite = flags.suite ?? 'repository';
if (!['repository', 'actions', 'workflow'].includes(suite) || (suite !== 'repository' && flags.mode))
  throw new Error('Select repository, actions or workflow; small cases define their own assignment shape.');

const actions = suite !== 'repository';
if (flags.mode && !['solo', 'team'].includes(flags.mode))
  throw new Error('Select solo or team, or omit mode for both.');

const modes = flags.mode ? [flags.mode] : ['solo', 'team'];
const selectedActions = (suite === 'workflow' ? workflowCases(randomUUID()) : actionCases(randomUUID())).filter((entry) => !flags.case || entry.id === flags.case);
if (flags.case && (!actions || !selectedActions.length))
  throw new Error('Select an existing action case with --suite=actions.');

const protocol = actions
  ? { contextTokens: 32768, outputTokens: 2048, thinking: true, physicalRequestLimit: selectedActions.reduce((sum, entry) => sum + entry.maxRequests, 3), retries: 0, capacity: 1 }
  : { contextTokens: 32768, outputTokens: 4096, thinking: true, sharedRequestLimit: 20, physicalRequestLimit: modes.length * 20 + 3, timeoutSeconds: 480, retries: 0, capacity: 1 };
const plan = actions ? selectedActions.map(({ id, label, kind, mode, maxRequests, timeoutSeconds }) => ({ id, label, kind, mode, maxRequests, timeoutSeconds })) : modes.map((mode) => ({ label: 'connection-admission-' + mode, mode }));
if (!Object.hasOwn(flags, 'prepare') && !Object.hasOwn(flags, 'live')) {
  console.log(JSON.stringify({
    live: false,
    protocol,
    plan,
    note: 'Plan only. Prepare requires immutable --source and --revision. Live additionally requires explicit --endpoint and --model. No saved credentials or production connections are read.',
  }));
  process.exit(0);
}

if (!flags.source || !flags.revision || (Object.hasOwn(flags, 'live') && (!flags.endpoint || !flags.model)))
  throw new Error('Immutable source and runtime revisions are required; live inference also requires an explicit endpoint and model.');

const endpoint = flags.endpoint ? new URL(flags.endpoint) : undefined;
if (endpoint && (endpoint.protocol !== 'http:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !(native ? ['/', '/v1/'] : ['/']).includes(endpoint.pathname) || isIP(endpoint.hostname) !== 4 || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(endpoint.hostname)))
  throw new Error('Select an explicit private IPv4 HTTP root endpoint without credentials.');

if (native && Object.hasOwn(flags, 'live') && (!flags['api-key-file'] || !flags['native-metadata']))
  throw new Error('Native live runs require explicit private credential and observed GPU profile files.');

const credentialFile = flags['api-key-file'] && path.resolve(root, flags['api-key-file']);
const apiKey = credentialFile ? (await fs.readFile(credentialFile, 'utf8')).trim() : undefined;
const nativeProfile = native && flags['native-metadata'] ? JSON.parse(await fs.readFile(path.resolve(root, flags['native-metadata']), 'utf8')) : undefined;
if (nativeProfile && (nativeProfile.model !== flags.model || nativeProfile.contextTokens !== protocol.contextTokens || nativeProfile.gpuResident !== true))
  throw new Error('Native model, actual context and observed GPU residency must match the selected protocol.');

const revision = (await safeGit(['rev-parse', '--verify', flags.revision + '^{commit}'], {
  cwd: root,
})).stdout.trim();
const sourceRevision = (await safeGit(['rev-parse', '--verify', flags.source + '^{commit}'], {
  cwd: root,
})).stdout.trim();
const output = path.resolve(root, flags.output ?? 'artifacts/rtx-validation-' + new Date().toISOString().replace(/[:.]/g, '-'));
await fs.mkdir(output, {
  recursive: false,
  mode: 0o700,
});
const runtime = await archivedRuntime({
  repo: root,
  revision,
  directory: output,
});
const load = (file) => import(pathToFileURL(path.join(runtime, file)).href);
const [{ createApplication }, { modelTransports }, { SandboxedCommands }, { NativeSandbox }, { ProviderFailure }] = await Promise.all([
  load('modules/application/create-application.ts'),
  load('modules/models/transports.ts'),
  load('modules/commands/sandboxed-commands.ts'),
  load('modules/commands/native-sandbox.ts'),
  load('agent/contracts/provider-errors.ts'),
]);
const fixture = repositoryCases.find((entry) => entry.id === 'connection-admission');
const archive = path.join(output, 'source.tar');
const source = path.join(output, 'source');
await fs.mkdir(source);
if (!actions) {
  await safeGit(['archive', '--format=tar', '--output', archive, sourceRevision], {
    cwd: root,
  });
  await promisify(execFile)('tar', ['-xf', archive, '-C', source]);
  await fs.symlink(path.join(root, 'node_modules'), path.join(source, 'node_modules'), 'dir');
}

const writeFiles = async (directory, files) => {
  for (const [relative, text] of Object.entries(files)) {
    const filename = path.join(directory, relative);
    await fs.mkdir(path.dirname(filename), {
      recursive: true,
    });
    await fs.writeFile(filename, text);
  }
};
const oracles = path.join(output, 'oracles');
await fs.mkdir(oracles);
const protectedPaths = [path.join(root, '.buro/private'), oracles, ...(credentialFile ? [credentialFile] : []), ...plan.map((entry) => path.join(output, entry.label, 'data/private'))];
const oracleCommands = new SandboxedCommands({
  sandbox: new NativeSandbox({
    readPaths: [path.join(root, 'node_modules'), oracles],
    privatePaths: protectedPaths.filter((entry) => entry !== oracles),
  }),
});
const controls = [];
const cases = [];
const requests = [];
const captures = new Set();
const preflight = {};
let metadata;
let phase = 'preflight';
let phaseSignal;
const identity = new AsyncLocalStorage();
const shutdown = new AbortController();
const interrupt = () => {
  preflight.interrupted = true;
  shutdown.abort();
};
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
const scriptHash = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
const harnessManifest = await Promise.all(['rtx-validation.mjs', 'llama-cpp-profile.mjs', 'action-cases.mjs', 'workflow-cases.mjs', 'repository-cases.mjs', 'analyze-team.mjs', 'runtime.mjs'].map(async (file) => ({ path: 'tooling/research/' + file, sha256: createHash('sha256').update(await fs.readFile(new URL(file, import.meta.url))).digest('hex') })));
let writes = Promise.resolve();
const report = () => ({ suite, sourceRevision, runtimeRevision: revision, scriptHash, harnessManifest, protocol, plan, model: { id: flags.model, transport: transportId, ...metadata }, controls, preflight, cases, requests, privateEndpoint: endpoint?.origin, limitations: [actions ? 'Small isolated actions do not establish repository completion or a general model ranking.' : 'One controlled repository regression, one solo and one one-helper run; no general model ranking.', 'Client cancellation and subsequent recovery do not prove physical GPU termination.', 'No direct NVIDIA telemetry is available through the model API.', 'No native process-reuse claim follows from a portable HTTP transport.', 'Missing terminal token/timing data remains unknown. No local dollar cost is inferred.', 'Hardware, model, fixture and wall deadline must be considered before comparing studies.'] });
const persist = () => {
  const body = JSON.stringify(report(), null, 2) + '\n';
  const pending = writes.then(async () => {
    await fs.writeFile(path.join(output, 'report.pending.json'), body, {
      mode: 0o600,
    });
    await fs.rename(path.join(output, 'report.pending.json'), path.join(output, 'report.json'));
  });
  writes = pending.catch(() => {});
  return pending;
};
const qa = async (workspace, argv) => {
  const result = await oracleCommands.run({
    workspace,
    argv,
    allowNetwork: false,
    timeoutMs: 60000,
    maxOutputBytes: 16000,
    signal: AbortSignal.timeout(65000),
  });
  return { passed: result.exitCode === 0 && !result.error && !result.interrupted, ...result };
};
const verify = async (workspace, label) => {
  const testDirectory = path.join(oracles, label, 'tests/integration');
  await fs.mkdir(testDirectory, {
    recursive: true,
  });
  const testText = (await fs.readFile(path.join(source, fixture.test), 'utf8')).replaceAll('../../modules/', path.join(workspace, 'modules') + '/').replaceAll('../../agent/', path.join(workspace, 'agent') + '/');
  const filename = path.join(testDirectory, path.basename(fixture.test));
  await fs.writeFile(filename, testText);
  return qa(workspace, [process.execPath, '--test', '--test-name-pattern', fixture.pattern, filename]);
};
const metadataRequest = async (route) => {
  const response = await fetch(new URL(route, endpoint), {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    ...(apiKey ? { headers: { Authorization: 'Bearer ' + apiKey } } : {}),
  });
  if (!response.ok)
    throw new Error('Metadata endpoint failed: ' + response.status);

  return response.json();
};
const guardedFetch = async (url, options = {}) => {
  const target = new URL(url);
  const inferencePath = native ? new URL('chat/completions', endpoint).pathname : '/api/chat';
  const routes = native ? [inferencePath, '/v1/models', '/models'] : ['/api/chat', '/api/tags', '/api/show'];
  if (target.origin !== endpoint.origin || !routes.includes(target.pathname))
    throw new ProviderFailure('EXPERIMENT_ENDPOINT_REJECTED', 'Request outside the selected local API.', {
      outcome: 'not-dispatched',
    });

  if (target.pathname !== inferencePath)
    return fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(8000)].filter(Boolean)),
    });

  const wire = JSON.parse(options.body);
  const owner = identity.getStore();
  const validSettings = native ? wire.chat_template_kwargs?.enable_thinking === true && wire.max_tokens === protocol.outputTokens : wire.think === true && wire.options?.num_ctx === protocol.contextTokens && wire.options?.num_predict === protocol.outputTokens;
  if (!owner || wire.model !== flags.model || !validSettings || Buffer.byteLength(options.body) > 196608 || requests.length >= protocol.physicalRequestLimit)
    throw new ProviderFailure('EXPERIMENT_REQUEST_REJECTED', 'Local inference request exceeds the fixed protocol.', {
      outcome: 'not-dispatched',
    });

  const row = { sequence: requests.length + 1, label: phase, requestId: owner.requestId, model: wire.model, thinking: true, contextTokens: protocol.contextTokens, outputTokens: protocol.outputTokens, bytes: Buffer.byteLength(options.body), status: 'reserved' };
  requests.push(row);
  await persist();
  const started = performance.now();
  try {
    const response = await fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.any([options.signal, phaseSignal].filter(Boolean)),
    });
    row.httpStatus = response.status;
    row.status = response.ok ? 'streaming' : 'rejected';
    if (!response.ok)
      row.errorBody = (await response.clone().text()).slice(0, 6000);

    if (native && response.ok) {
      const capture = response.clone().text().then((body) => {
        row.nativeTiming = llamaCppTiming(body);
      }).catch(() => {
        row.nativeTimingUnavailable = true;
      }).finally(async () => {
        captures.delete(capture);
        await persist();
      });
      captures.add(capture);
      void capture.catch(() => {});
    }

    return response;
  } catch (error) {
    row.status = 'failed';
    throw error;
  } finally {
    row.headerSeconds = (performance.now() - started) / 1000;
    await persist();
  }
};
const availableTransports = native
  ? [await llamaCppTransport({
      runtime,
      fetch: guardedFetch,
    })]
  : modelTransports({
      fetch: guardedFetch,
    });
const transports = availableTransports.map((transport) => ({ ...transport, create(input) {
  const backend = transport.create(input);
  const complete = backend.complete.bind(backend);
  backend.complete = (request) => identity.run({
    requestId: request.requestId,
  }, async () => {
    const started = performance.now();
    let row;
    try {
      const result = await complete({
        ...request,
        signal: AbortSignal.any([request.signal, shutdown.signal]),
        onAttempt: async (attempt) => {
          row = requests.find((entry) => entry.requestId === request.requestId);
          if (row && attempt.status !== 'running') {
            Object.assign(row, {
              status: attempt.status,
              usage: attempt.usage,
              timing: attempt.timing,
              failureCode: attempt.errorCode,
              outcome: attempt.outcome,
            });
            await persist();
          }

          await request.onAttempt?.(attempt);
        },
      });
      if (row)
        Object.assign(row, {
          finish: result.finish,
          continuationObserved: result.message.continuation !== undefined,
        });

      return result;
    } finally {
      row ??= requests.find((entry) => entry.requestId === request.requestId);
      if (row)
        row.wallSeconds = (performance.now() - started) / 1000;

      await persist();
    }
  });
  return backend;
} }));
const configuration = { id: 'rtx-validation', name: 'Local RTX validation', transport: transportId, model: flags.model, endpoint: endpoint?.href, local: true, thinking: true, contextTokens: protocol.contextTokens, outputTokens: protocol.outputTokens, capacity: 1, resourceGroup: 'selected-local-gpu', resourceCapacity: 1, retries: 0, revision: 'rtx-validation' };
try {
  if (actions) {
    const control = actionCases('CONTROL').find((entry) => entry.id === 'edit');
    await writeFiles(source, control.files);
    controls.push({
      name: 'action-regression',
      ...await qa(source, [process.execPath, '--test', 'checks/value.test.mjs']),
    });
    await writeFiles(source, control.expectedFiles);
    controls.push({
      name: 'action-fixed',
      ...await qa(source, [process.execPath, '--test', 'checks/value.test.mjs']),
    });
    if (controls[0].passed || !controls[1].passed)
      throw new Error('Action controls failed; inference is refused.');
  } else {
    controls.push({
      name: 'source-types',
      ...await qa(source, ['npm', 'run', 'typecheck']),
    });
    controls.push({
      name: 'fixed-source',
      ...await verify(source, 'green'),
    });
    await fs.writeFile(path.join(source, fixture.files[0]), introduceRegression(await fs.readFile(path.join(source, fixture.files[0]), 'utf8'), fixture.mutations));
    controls.push({
      name: 'regressed-source',
      ...await verify(source, 'red'),
    });
    if (!controls[0].passed || !controls[1].passed || controls[2].passed)
      throw new Error('Source controls failed; inference is refused.');
  }

  await safeGit(['init', '-q'], {
    cwd: source,
  });
  await safeGit(['add', '.'], {
    cwd: source,
  });
  await safeGit(['-c', 'user.name=Research', '-c', 'user.email=research@example.invalid', 'commit', '-qm', fixture.title], {
    cwd: source,
  });
  await persist();
  if (Object.hasOwn(flags, 'live')) {
    if (native) {
      const catalogue = await metadataRequest('/v1/models');
      if (!catalogue.data?.some((entry) => entry.id === flags.model))
        throw new Error('The native server does not expose the selected model alias.');

      const props = await metadataRequest('/props');
      if (props.default_generation_settings?.n_ctx !== protocol.contextTokens || props.total_slots !== protocol.capacity)
        throw new Error('Native actual context and slot capacity must match the selected protocol.');

      const evidence = Object.fromEntries(['model', 'contextTokens', 'cpuMoe', 'threads', 'gpuResident', 'engineVersion', 'engineSha256', 'weightsSha256', 'weightBytes', 'gpuSample', 'sampledAtUtc'].map((key) => [key, nativeProfile[key]]));
      metadata = { nativeProfile: evidence, serverContextTokens: props.default_generation_settings?.n_ctx, serverSlots: props.total_slots };
    } else {
      const catalogue = await metadataRequest('/api/tags');
      const selected = catalogue.models.find((entry) => entry.name === flags.model);
      if (!selected || !['tools', 'thinking'].every((capability) => selected.capabilities?.includes(capability)))
        throw new Error('The selected installed model must advertise tools and thinking.');

      metadata = { digest: selected.digest, size: selected.size, details: selected.details, capabilities: selected.capabilities, initialLoadedModels: (await metadataRequest('/api/ps')).models.map((entry) => entry.name) };
      if (metadata.initialLoadedModels.length)
        throw new Error('Another model is already loaded; preserve it and do not start this study.');
    }

    const backend = transports.find((entry) => entry.id === transportId).create({
      configuration,
      apiKey,
    });
    const tool = { name: 'read_fixture', description: 'Read the requested probe file and return its contents.', parameters: { type: 'object', properties: { path: { type: 'string', enum: ['probe.txt'] } }, required: ['path'], additionalProperties: false } };
    const request = (messages, tools, extra = {}) => ({
      requestId: randomUUID(),
      sessionId: 'preflight',
      workspace: source,
      model: flags.model,
      contextTokens: protocol.contextTokens,
      maxOutputTokens: protocol.outputTokens,
      schema: undefined,
      messages,
      tools,
      signal: AbortSignal.timeout(120000),
      onProgress() {},
      async executeTool() {
        throw new Error('The preflight host owns its single controlled fixture.');
      },
      ...extra,
    });
    const messages = [{ role: 'user', content: 'Read probe.txt using read_fixture. After the tool returns, reply with the exact token in its contents. Do not guess the token.' }];
    const first = await backend.complete(request(messages, [tool]));
    const call = first.message.toolCalls?.[0];
    preflight.toolCallPassed = first.finish === 'tools' && first.message.toolCalls.length === 1 && call?.name === 'read_fixture' && call.arguments.path === 'probe.txt';
    if (!preflight.toolCallPassed)
      throw new Error('The model did not produce the required valid tool call.');

    phase = 'cancellation';
    const cancel = new AbortController();
    let abortTimer;
    let firstData;
    const cancelStarted = performance.now();
    try {
      await backend.complete(request([{ role: 'user', content: 'Write consecutive integers from 1 to 10000, one per line. Continue until you reach 10000.' }], [], {
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(30000)]),
        onProgress() {
          if (firstData === undefined) {
            firstData = (performance.now() - cancelStarted) / 1000;
            abortTimer = setTimeout(() => cancel.abort(), 150);
          }
        },
      }));
      preflight.cancellation = { passed: false, firstDataSeconds: firstData, reason: 'The response completed before cancellation.' };
    } catch (error) {
      preflight.cancellation = { passed: cancel.signal.aborted, firstDataSeconds: firstData, elapsedSeconds: (performance.now() - cancelStarted) / 1000, code: error.code };
    } finally { clearTimeout(abortTimer); }
    if (!preflight.cancellation.passed)
      throw new Error('Client cancellation was not observed.');

    phase = 'tool-follow-up';
    const token = randomUUID();
    const second = await backend.complete(request([...messages, first.message, { role: 'tool', toolCallId: call.id, toolName: call.name, content: 'Token: ' + token }], []));
    preflight.followUpPassed = second.finish === 'stop' && second.message.content.includes(token);
    if (!native)
      preflight.loadedAfterProbe = (await metadataRequest('/api/ps')).models;

    if (!preflight.followUpPassed)
      throw new Error('Tool follow-up after client cancellation did not return the fixture token.');

    preflight.gpuResident = native ? nativeProfile.gpuResident : preflight.loadedAfterProbe.some((entry) => entry.name === flags.model && entry.size_vram > 0);
    if (!preflight.gpuResident)
      throw new Error('The selected RTX model has no reported GPU residency; task inference is refused.');

    await persist();
    console.log(JSON.stringify({
      phase: 'preflight',
      toolCallPassed: true,
      cancellationPassed: true,
      followUpPassed: true,
    }));
    for (const entry of plan) {
      shutdown.signal.throwIfAborted();
      phase = entry.label;
      const controller = new AbortController();
      phaseSignal = controller.signal;
      const directory = path.join(output, entry.label);
      const action = actions && selectedActions.find((item) => item.id === entry.id);
      let taskSource = source;
      if (action) {
        taskSource = path.join(directory, 'source');
        await writeFiles(taskSource, action.files);
        await safeGit(['init', '-q'], {
          cwd: taskSource,
        });
        await safeGit(['add', '.'], {
          cwd: taskSource,
        });
        await safeGit(['-c', 'user.name=Research', '-c', 'user.email=research@example.invalid', 'commit', '-qm', action.title], {
          cwd: taskSource,
        });
      }

      const commands = new SandboxedCommands({
        sandbox: new NativeSandbox({
          readPaths: [path.join(root, 'node_modules')],
          privatePaths: protectedPaths,
        }),
      });
      const app = await createApplication({
        directory: path.join(directory, 'data'),
        transports,
        commands: { run: (input) => commands.run({
          ...input,
          allowNetwork: false,
        }), close: () => commands.close() },
      });
      let timer;
      let stopRun;
      const started = performance.now();
      try {
        const saved = await app.modelConfigurations.save({
          configuration,
          apiKey,
          default: true,
        });
        if (!saved.ok)
          throw new Error(saved.error);

        await app.settings.update({
          review: { enabled: false },
        });
        const project = await app.projects.connect({
          root: taskSource,
        });
        if (!project.ok)
          throw new Error(project.error);

        const task = await app.tasks.create({
          projectId: project.project.id,
          title: action ? action.title : fixture.title,
          description: action ? action.description : fixture.description + '\nOnly edit ' + fixture.files.join(', ') + ', and optionally add tests/integration/solution-' + fixture.id + '.test.ts. Dependencies are installed. Use focused local checks. No network, dependency changes, commits or changes to existing tests. Report changed paths, verification and unresolved issues.',
        });
        const mode = entry.mode === 'solo' ? 'Implement directly without delegation.' : 'Use one collaborator to implement directly without nested delegation. Give it a concise assignment and paths. Wait for it, inspect its changes, assess its check evidence and complete any necessary independent review. Do not start another collaborator.';
        const run = await app.runs.start({
          taskId: task.id,
          options: { modelId: configuration.id, budget: { maxRequests: entry.maxRequests ?? protocol.sharedRequestLimit }, instructions: action ? 'Complete only the stated short action and report the observed result.' : mode + ' Complete the stated task and report observed checks and remaining limitations.' },
        });
        if (!run.ok)
          throw new Error(run.error);

        stopRun = () => {
          controller.abort();
          app.runs.cancel({
            id: run.run.id,
          });
        };
        shutdown.signal.addEventListener('abort', stopRun, {
          once: true,
        });
        if (shutdown.signal.aborted)
          stopRun();

        timer = setTimeout(() => {
          controller.abort();
          void app.runs.cancel({
            id: run.run.id,
          });
        }, (entry.timeoutSeconds ?? protocol.timeoutSeconds) * 1000);
        const finished = await app.runs.wait({
          id: run.run.id,
        });
        clearTimeout(timer);
        const executionSeconds = (performance.now() - started) / 1000;
        if (action) {
          const changes = await app.results.inspect({
            runId: finished.id,
          });
          if (!changes.ok)
            throw new Error('Action changes could not be inspected.');

          const inspected = await qa(finished.workspace, [process.execPath, '-e', 'const fs=require("node:fs");const names=JSON.parse(process.argv[1]);const files={};for(const name of names){try{const stat=fs.lstatSync(name);if(stat.isFile()&&stat.size<=8192)files[name]=fs.readFileSync(name,"utf8");}catch{}}console.log(JSON.stringify(files));', JSON.stringify(Object.keys(action.files))]);
          const files = inspected.passed && !inspected.truncated ? JSON.parse(inspected.stdout) : {};
          const verdict = (suite === 'workflow' ? workflowVerdict : actionVerdict)({
            entry: action,
            run: finished,
            files,
            changedPaths: changes.files.map((file) => file.path),
            sessions: await app.sessions.list({
              runId: finished.id,
            }),
            activities: await app.activity.list({
              runId: finished.id,
            }),
          });
          const ledger = await app.usage.summary({
            runId: finished.id,
            includePrevious: true,
          });
          cases.push({
            ...entry,
            ...verdict,
            fixtureHash: action.fixtureHash,
            status: finished.status,
            error: finished.error,
            executionSeconds,
            wallSeconds: (performance.now() - started) / 1000,
            ledger: { ...ledger, runIds: undefined },
            analysis: analyzeTeam(path.join(directory, 'data/private/state.sqlite')),
          });
          await persist();
          console.log(JSON.stringify({
            label: entry.label,
            status: finished.status,
            ...verdict,
            executionSeconds,
          }));
          continue;
        }

        const verification = await verify(finished.workspace, entry.label);
        const changes = await app.results.inspect({
          runId: finished.id,
        });
        const allowedPaths = [...fixture.files, 'tests/integration/solution-' + fixture.id + '.test.ts'];
        const allowedFilesOnly = changes.ok && changes.files.every((file) => allowedPaths.includes(file.path));
        const types = await qa(finished.workspace, ['npm', 'run', 'typecheck']);
        const lint = await qa(finished.workspace, [path.join(root, 'node_modules/.bin/eslint'), ...fixture.files, ...changes.files.filter((file) => file.path === allowedPaths[1]).map((file) => file.path)]);
        const ledger = await app.usage.summary({
          runId: finished.id,
          includePrevious: true,
        });
        const analysis = analyzeTeam(path.join(directory, 'data/private/state.sqlite'));
        cases.push({
          ...entry,
          status: finished.status,
          error: finished.error,
          executionSeconds,
          wallSeconds: (performance.now() - started) / 1000,
          verification,
          allowedFilesOnly,
          changedPaths: changes.files.map((file) => file.path),
          types,
          lint,
          passed: finished.status === 'completed' && verification.passed && allowedFilesOnly && types.passed && lint.passed,
          assignmentShapeMatched: analysis.directCollaborators === (entry.mode === 'team' ? 1 : 0) && analysis.nestedCollaborators === 0,
          ledger: { ...ledger, runIds: undefined },
          analysis,
        });
        await persist();
        console.log(JSON.stringify({
          label: entry.label,
          status: finished.status,
          passed: cases.at(-1).passed,
          targetPassed: verification.passed,
          typesPassed: types.passed,
          lintPassed: lint.passed,
          executionSeconds,
        }));
      } finally {
        clearTimeout(timer);
        if (stopRun)
          shutdown.signal.removeEventListener('abort', stopRun);

        controller.abort();
        await app.close();
        phaseSignal = undefined;
        await persist();
      }
    }
    if (!native)
      preflight.finalLoadedModels = (await metadataRequest('/api/ps')).models;
  }
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  await oracleCommands.close();
  await Promise.allSettled([...captures]);
  await persist();
  console.log(JSON.stringify({
    output: path.relative(root, output),
    cases: cases.length,
    requests: requests.length,
  }));
}
