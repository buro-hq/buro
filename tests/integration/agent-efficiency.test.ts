import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelProvider, ModelMessage } from '../../agent/contracts/model.ts';
import { ProviderFailure } from '../../agent/contracts/provider-errors.ts';
import { OllamaProvider } from '../../agent/providers/ollama.ts';
import { createApplication } from '../../modules/application/create-application.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { CodexBackend } from '../../modules/engines/codex-backend.ts';
import { ModelAdmission } from '../../modules/models/admission.ts';
import { modelTransports } from '../../modules/models/transports.ts';
import { ModelRegistry } from '../../modules/models/registry.ts';
import { conversationContext, projectContext, type ProjectionState } from '../../modules/sessions/context.ts';
import { verificationTools, type Verification } from '../../modules/commands/verification-tools.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { UsageService, usageCost } from '../../modules/usage/index.ts';
import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { EventBus } from '../../modules/events/bus.ts';
import type { UsageAttempt, Run } from '#shared/contracts';

const reply = () => ({ model: 'fixture', finish: 'stop' as const, message: { role: 'assistant' as const, content: 'Done' } });
const fixture = async (t: { after(callback: () => Promise<void>): void }, complete: ModelProvider['complete']) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-efficiency-test-'));
  const transports = [{ id: 'fixture', reuseOnMetadataEdit: true, create: ({ configuration }: { configuration: { id: string; revision: string } }) => new ModelBackend({
    provider: { id: configuration.id, revision: configuration.revision, local: true, complete },
    retries: 1,
    retryDelayMs: 0,
  }) }];
  const result = { directory, transports, app: await createApplication({
    directory,
    transports,
  }) };
  t.after(async () => {
    await result.app.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  await result.app.modelConfigurations.save({
    configuration: { id: 'one', name: 'One', transport: 'fixture', model: 'fixture' },
  });
  return result;
};

test('tool workspace is explicit and stable within a turn and refreshes without rewriting saved history', async (t) => {
  const headers: string[] = [];
  const f = await fixture(t, async (request) => {
    headers.push(request.messages.find((message) => message.role === 'system')!.content);
    return request.messages.some((message) => message.role === 'tool')
      ? reply()
      : { model: 'fixture', finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'location', name: 'location', arguments: {} }] } };
  });
  f.app.tools.register({
    effect: 'read',
    definition: { name: 'location', description: 'Observe the fixture workspace.', parameters: {} },
    async execute() { return { content: 'Observed' }; },
  });
  const session = await f.app.sessions.create();
  const other = path.join(f.directory, 'other-workspace');
  await fs.mkdir(other);
  for (const workspace of [f.directory, other])
    assert.equal((await f.app.sessions.run({
      sessionId: session.sessionId,
      input: 'Inspect the workspace.',
      workspace,
      tools: ['location'],
      readOnly: workspace === other,
    })).ok, true);

  assert.equal(headers.length, 3);
  assert.equal(headers[0], headers[1]);
  assert.ok(headers[0].includes(JSON.stringify({
    workspace: f.directory,
    readOnly: false,
  })));
  assert.ok(headers[2].includes(JSON.stringify({
    workspace: other,
    readOnly: true,
  })));
  assert.notEqual(headers[1], headers[2]);
  assert.equal(JSON.stringify(await f.app.sessions.history({
    sessionId: session.sessionId,
  })).includes('Tool execution workspace'), false);
});

test('copied history retains receipt access and compatible private continuation without granting unrelated access', async (t) => {
  let continuationSeen = false;
  const f = await fixture(t, async (request) => {
    if (request.messages.at(-1)?.content === 'continue') {
      continuationSeen = request.messages.some((message) => message.continuation !== undefined);
      return reply();
    }

    if (!request.messages.some((message) => message.role === 'tool'))
      return { model: 'fixture', finish: 'tools', message: { role: 'assistant', content: '', continuation: { reasoningContent: 'Private fixture state' }, toolCalls: [{ id: 'large', name: 'large', arguments: {} }] } };

    return reply();
  });
  f.app.tools.register({
    effect: 'read',
    definition: { name: 'large', description: 'Fixture', parameters: {} },
    async execute() { return { content: 'x'.repeat(30000) }; },
  });
  const source = await f.app.sessions.create();
  await f.app.sessions.run({
    sessionId: source.sessionId,
    input: 'read',
    workspace: f.directory,
  });
  const history = await f.app.sessions.history({
    sessionId: source.sessionId,
  });
  const receipt = JSON.parse(history.messages.find((message) => message.role === 'tool')!.content).receipt;
  const copied = await f.app.sessions.create({
    sourceSessionId: source.sessionId,
  });
  const unrelated = await f.app.sessions.create();
  for (const [sessionId, denied] of [[copied.sessionId, false], [unrelated.sessionId, true]] as const) {
    const result = await f.app.tools.execute({
      name: 'receipt_read',
      arguments: { receipt },
      context: { sessionId, workspace: f.directory, signal: AbortSignal.timeout(5000) },
    });
    assert.equal(result.isError === true, denied);
  }
  await f.app.sessions.run({
    sessionId: copied.sessionId,
    input: 'continue',
    workspace: f.directory,
  });
  assert.equal(continuationSeen, true);
  assert.ok(!JSON.stringify(await f.app.sessions.history({
    sessionId: copied.sessionId,
  })).includes('Private fixture state'));
});

test('metadata and price edits preserve compatibility but changing the model invalidates it', async (t) => {
  const f = await fixture(t, async () => reply());
  const initialBackend = f.app.models.get()!.backend;
  const initial = initialBackend.revision;
  await f.app.modelConfigurations.save({
    configuration: { id: 'one', name: 'Renamed', transport: 'fixture', model: 'fixture', pricing: { inputPerMillion: 2 } },
  });
  assert.equal(f.app.models.get()!.backend.revision, initial);
  assert.equal(f.app.models.get()!.backend, initialBackend, 'Metadata edits retain owned native controllers and other backend resources.');
  await f.app.modelConfigurations.save({
    configuration: { id: 'one', name: 'Renamed', transport: 'fixture', model: 'another' },
  });
  assert.notEqual(f.app.models.get()!.backend.revision, initial);
});

test('transport retries are separately metered and price snapshots survive later edits', async (t) => {
  let calls = 0;
  const f = await fixture(t, async () => {
    if (++calls === 1)
      throw new ProviderFailure('MODEL_UNAVAILABLE', 'Retry fixture', {
        outcome: 'unknown',
      });

    return { ...reply(), usage: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 10 } };
  });
  await f.app.modelConfigurations.save({
    configuration: { id: 'one', name: 'One', transport: 'fixture', model: 'fixture', pricing: { inputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 2 } },
  });
  const session = await f.app.sessions.create({
    runId: 'fixture-run',
  });
  await f.app.sessions.run({
    sessionId: session.sessionId,
    input: 'complete',
    workspace: f.directory,
  });
  await f.app.modelConfigurations.save({
    configuration: { id: 'one', name: 'One', transport: 'fixture', model: 'fixture', pricing: { inputPerMillion: 99 } },
  });
  const rows = await f.app.usage.list({
    runId: 'fixture-run',
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.status), ['failed', 'completed']);
  assert.equal(rows[0].usage, undefined);
  assert.equal(rows[1].pricing!.inputPerMillion, 1);
  assert.equal(rows[1].usage!.cachedInputTokens, 80);
});

test('linked-run accounting sums frozen per-model prices and marks unknown attempts partial', async (t) => {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  t.after(() => storage.close());
  const base: Run = { id: 'first', taskId: 'task', projectId: 'project', sessionId: 'one', workspace: '.', base: 'HEAD', status: 'completed', createdAt: '2026-11-28' };
  const runs = new Map([['first', base], ['second', { ...base, id: 'second', previousRunId: 'first' }]]);
  const usage = new UsageService({
    store: storage.records('usage'),
    runs: { get: async ({ id }) => runs.get(id) },
    sessions: { list: async () => [] },
    events: new EventBus(),
  });
  const row: UsageAttempt = { id: 'a', requestId: 'a', attempt: 0, sessionId: 'one', runId: 'first', modelId: 'cheap', model: 'cheap', revision: 'one', scope: 'prompt', status: 'completed', createdAt: 'now', usage: { inputTokens: 1000000, outputTokens: 0 }, pricing: { inputPerMillion: 1 } };
  await usage.record(row);
  await usage.record({
    ...row,
    id: 'b',
    requestId: 'b',
    runId: 'second',
    modelId: 'expensive',
    pricing: { inputPerMillion: 10 },
  });
  row.pricing!.inputPerMillion = 500;
  assert.equal((await usage.summary({
    runId: 'second',
    includePrevious: true,
  })).estimatedCost, 11);
  await usage.record({
    ...row,
    id: 'c',
    requestId: 'c',
    runId: 'second',
    status: 'failed',
    usage: undefined,
  });
  const summary = await usage.summary({
    runId: 'second',
    includePrevious: true,
  });
  assert.equal(summary.estimatedCost, 11);
  assert.equal(summary.partial, true);
  assert.equal(summary.unknownAttempts, 1);
});

test('missing prices and cache partitions remain partial rather than silently free', () => {
  assert.deepEqual(usageCost({
    usage: { inputTokens: 1000000, outputTokens: 1000000 },
    pricing: { inputPerMillion: 1 },
  }), {
    value: 1,
    partial: true,
  });
  assert.deepEqual(usageCost({
    usage: { inputTokens: 1000000, outputTokens: 0 },
    pricing: { inputPerMillion: 1, cachedInputPerMillion: 0.1 },
  }), {
    partial: true,
  });
  assert.deepEqual(usageCost({
    usage: { inputTokens: 1000000, cachedInputTokens: 200000, cacheWriteInputTokens: 100000, outputTokens: 0 },
    pricing: { inputPerMillion: 1, cachedInputPerMillion: 0.1, cacheWriteInputPerMillion: 2 },
  }), {
    value: 0.9199999999999999,
    partial: false,
  });
});

test('calibration survives a later turn and application restart', async (t) => {
  const f = await fixture(t, async () => ({ ...reply(), usage: { inputTokens: 1000, outputTokens: 1 } }));
  const session = await f.app.sessions.create({
    runId: 'run',
  });
  await f.app.sessions.run({
    sessionId: session.sessionId,
    input: 'z'.repeat(1000),
    tools: [],
    workspace: f.directory,
  });
  await f.app.close();
  f.app = await createApplication({
    directory: f.directory,
    transports: f.transports,
  });
  await f.app.sessions.run({
    sessionId: session.sessionId,
    input: 'follow up',
    tools: [],
    workspace: f.directory,
  });
  const rows = await f.app.usage.list({
    runId: 'run',
  });
  assert.ok(rows[1].context!.density > 0.25);
});

test('stable projection preserves tool correlation and the task across compaction and checkpoint reload', () => {
  const history = [{ id: 'system', role: 'system' as const, content: 'Policy' }, { id: 'task', role: 'user' as const, content: 'Do the requested task' }] as (ModelMessage & { id: string })[];
  let state: ProjectionState | undefined;
  let previous = '';
  let oldPrevious = '';
  let changes = 0;
  let oldChanges = 0;
  for (let index = 0; index < 80; index++) {
    history.push({
      id: 'a' + index,
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call-' + index, name: 'read_file', arguments: {} }],
    }, {
      id: 't' + index,
      role: 'tool',
      content: 'file-' + index + ':' + 'x'.repeat(1400),
      toolCallId: 'call-' + index,
    });
    const projected = projectContext({
      id: 'projection',
      revision: 'one',
      previous: state,
      messages: history,
      contextTokens: 8192,
      outputTokens: 2048,
      headroom: 0.25,
    });
    state = JSON.parse(JSON.stringify(projected.state)) as ProjectionState;
    const calls = new Set(projected.messages.flatMap((message) => (message.toolCalls ?? []).map((call) => call.id)));
    assert.ok(projected.messages.some((message) => message.content === 'Do the requested task'));
    assert.ok(projected.messages.filter((message) => message.role === 'tool').every((message) => calls.has(message.toolCallId!)));
    const current = JSON.stringify(projected.messages);
    const old = JSON.stringify(conversationContext({
      messages: history,
      contextTokens: 8192,
      outputTokens: 2048,
    }));
    if (previous && previous.slice(0, 1000) !== current.slice(0, 1000))
      changes++;

    if (oldPrevious && oldPrevious.slice(0, 1000) !== old.slice(0, 1000))
      oldChanges++;

    previous = current;
    oldPrevious = old;
  }
  assert.ok(changes < oldChanges / 2, `${changes} stable changes versus ${oldChanges} old changes`);
});

test('compaction retains the latest observed action even when its arguments exceed the request view', () => {
  const history = [
    { id: 'system', role: 'system' as const, content: 'Policy '.repeat(100) },
    { id: 'task', role: 'user' as const, content: 'Finish the queue correction' },
    { id: 'old', role: 'assistant' as const, content: 'Earlier context '.repeat(2000) },
    { id: 'check', role: 'assistant' as const, content: '', toolCalls: [{ id: 'check-call', name: 'verification_run', arguments: { command: 'very long generated check '.repeat(1000) } }] },
    { id: 'check-result', role: 'tool' as const, toolCallId: 'check-call', content: JSON.stringify({
      verification: 'saved-check',
      output: JSON.stringify({
        exitCode: 1,
        stderr: 'AssertionError: the generated expectation was wrong',
        stdout: '',
      }),
    }) },
  ];
  const original = structuredClone(history);
  const input = { id: 'view', revision: 'one', messages: history, contextTokens: 4096, outputTokens: 1024, overheadTokens: 500 };
  const projected = projectContext(input);
  assert.equal(projected.compacted, true);
  assert.ok(projected.state.entries.some((entry) => entry.summaryIds?.includes('check-result')));
  assert.match(projected.messages.at(-1)!.content, /saved-check/);
  assert.match(projected.messages.at(-1)!.content, /exitCode.*1/);
  assert.match(projected.messages.at(-1)!.content, /expectation was wrong/);
  assert.ok(Buffer.byteLength(JSON.stringify(projected.messages)) * 0.25 + 500 <= 4096 - 1024);
  const restored = projectContext({
    ...input,
    previous: JSON.parse(JSON.stringify(projected.state)),
  });
  assert.deepEqual(restored.messages, projected.messages, 'An abbreviated observed exchange survives checkpoint reload without changing its meaning.');
  assert.deepEqual(history, original, 'Full arguments and outputs remain in saved history.');
});

test('context reserve yields to the latest result and compact output retains receipt and exit status', () => {
  const history = [
    { id: 'system', role: 'system' as const, content: 'Policy' },
    { id: 'task', role: 'user' as const, content: 'Finish this task' },
    { id: 'old', role: 'assistant' as const, content: 'old '.repeat(5000) },
    { id: 'action', role: 'assistant' as const, content: '', toolCalls: [{ id: 'call', name: 'command', arguments: { command: 'check '.repeat(200) } }] },
    { id: 'result', role: 'tool' as const, toolCallId: 'call', content: JSON.stringify({
      receipt: 'receipt-id',
      exitCode: 0,
      isError: false,
      head: 'passed '.repeat(2000),
    }) },
  ];
  const projected = projectContext({
    id: 'view',
    revision: 'one',
    messages: history,
    contextTokens: 1024,
    outputTokens: 256,
    headroom: 0.75,
  });
  assert.ok(projected.messages.some((message) => message.toolCalls?.[0].id === 'call'));
  const result = projected.messages.find((message) => message.toolCallId === 'call')!;
  assert.match(result.content, /receipt-id/);
  assert.match(result.content, /exitCode.*0/);
  assert.ok(Buffer.byteLength(JSON.stringify(projected.messages)) <= (1024 - 256) * 4);
});

test('Ollama retains a reported cache counter', async () => {
  const provider = new OllamaProvider({
    id: 'fixture',
    revision: 'one',
    local: true,
    endpoint: 'http://127.0.0.1:1',
    fetch: async () => new Response(JSON.stringify({
      done: true,
      done_reason: 'stop',
      model: 'fixture',
      message: { role: 'assistant', content: 'Done' },
      prompt_eval_count: 100,
      prompt_eval_cached_count: 80,
      eval_count: 1,
    }) + '\n'),
  });
  const completion = await provider.complete({
    requestId: 'one',
    model: 'fixture',
    messages: [],
    tools: [],
    schema: undefined,
    maxOutputTokens: 10,
    contextTokens: 100,
    signal: AbortSignal.timeout(5000),
    onProgress() {},
  });
  assert.equal(completion.usage!.cachedInputTokens, 80);
});

test('shared resource admission serializes aliases of one physical endpoint', async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let peak = 0;
  const factory = modelTransports({
    fetch: async () => {
      active++;
      peak = Math.max(peak, active);
      await barrier;
      active--;
      return new Response(JSON.stringify({
        done: true,
        done_reason: 'stop',
        model: 'fixture',
        message: { role: 'assistant', content: 'Done' },
      }) + '\n');
    },
  }).find((transport) => transport.id === 'ollama')!;
  const admission = new ModelAdmission();
  const backends = ['one', 'two'].map((id) => {
    const configuration = { id, name: id, revision: id, transport: 'ollama', model: 'same', endpoint: 'http://127.0.0.1:1', local: true, contextTokens: 100, outputTokens: 10, capacity: 1, resourceGroup: 'gpu', resourceCapacity: 1 };
    return admission.bind({
      configuration,
      backend: factory.create({
        configuration,
      }),
      defaultCapacity: 1,
    });
  });
  const pending = backends.map((backend) => backend.complete({
    requestId: 'one',
    sessionId: 'one',
    workspace: '.',
    messages: [],
    tools: [],
    model: 'same',
    schema: undefined,
    contextTokens: 100,
    maxOutputTokens: 10,
    signal: AbortSignal.timeout(5000),
    onProgress() {},
    async executeTool() { throw new Error('No tools'); },
  }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  await Promise.all(pending);
  assert.equal(peak, 1);
});

test('native process and compatible thread reuse send only the delta and do not double-count totals', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-native-reuse-'));
  const trace = path.join(directory, 'rpc.jsonl');
  const backend = new CodexBackend({
    id: 'native',
    revision: 'one',
    executable: process.execPath,
    args: [fileURLToPath(new URL('../fixtures/native-efficiency.cjs', import.meta.url)), trace],
    reuseProcess: true,
    reuseThread: true,
  });
  t.after(async () => {
    await backend.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  const messages: ModelMessage[] = [{ role: 'user', content: 'First task' }];
  const run = () => backend.complete({
    requestId: 'request',
    sessionId: 'session',
    workspace: directory,
    messages: [...messages],
    tools: [],
    model: 'fixture',
    schema: undefined,
    maxOutputTokens: 100,
    contextTokens: 8192,
    signal: AbortSignal.timeout(5000),
    onProgress() {},
    async executeTool() { throw new Error('No tools'); },
  });
  assert.equal((await run()).usage!.cachedInputTokens, 80);
  messages.push({
    role: 'assistant',
    content: 'Done',
  }, {
    role: 'user',
    content: 'Follow up',
  });
  const second = await run();
  assert.equal(second.usage!.inputTokens, 100);
  assert.equal(second.usage!.cachedInputTokens, 80);
  messages[0] = { role: 'user', content: 'Changed history' };
  await run();
  const rows = (await fs.readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(new Set(rows.map((row) => row.pid)).size, 1);
  assert.equal(rows.filter((row) => row.method === 'thread/start').length, 2);
  const turns = rows.filter((row) => row.method === 'turn/start');
  assert.deepEqual(JSON.parse(turns[1].input[0].text), [{ role: 'user', content: 'Follow up' }]);
  const models = new ModelRegistry();
  models.register({
    id: 'native',
    name: 'Native',
    backend,
    model: 'fixture',
    contextTokens: 8192,
    outputTokens: 100,
  });
  models.remove({
    id: 'native',
  });
  // An already-held backend can finish work, but its retired controller must not be reused.
  await run();
  const afterRemoval = (await fs.readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(new Set(afterRemoval.map((row) => row.pid)).size, 2);
});

test('verification reuse is explicit and invalidated by code or dependency receipt changes', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-verification-'));
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  t.after(async () => {
    await storage.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  await fs.writeFile(path.join(directory, 'code.ts'), 'one');
  await fs.writeFile(path.join(directory, '.gitignore'), 'node_modules/\n');
  await safeGit(['init', '-q'], {
    cwd: directory,
  });
  await safeGit(['add', '.'], {
    cwd: directory,
  });
  await safeGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture'], {
    cwd: directory,
  });
  let executions = 0;
  let failing = false;
  const tools = verificationTools({
    store: storage.records<Verification>('verification'),
    projects: { get: async () => undefined },
    commands: {
      async run(input) {
        executions++;
        assert.equal(input.allowNetwork, false);
        assert.deepEqual(input.argv.slice(0, 3), ['/bin/bash', '-o', 'pipefail']);
        return { stdout: 'Checks completed', stderr: '', exitCode: failing ? 1 : 0 };
      },
      async close() {},
    },
  });
  const run = tools.find((tool) => tool.definition.name === 'verification_run')!;
  const context = { sessionId: 'worker-one', workspace: directory, signal: AbortSignal.timeout(10000) };
  const execute = () => run.execute({
    arguments: { command: 'test fixture', reuse: true },
    context,
  });
  assert.equal(JSON.parse((await execute()).content).reused, false);
  context.sessionId = 'worker-two';
  assert.equal(JSON.parse((await execute()).content).reused, true);
  assert.equal(executions, 1);
  const list = tools.find((tool) => tool.definition.name === 'verification_list')!;
  const records = JSON.parse((await list.execute({
    arguments: {},
    context,
  })).content);
  const byId = () => run.execute({
    arguments: { verificationId: records[0].id, reuse: true },
    context,
  });
  assert.equal(JSON.parse((await byId()).content).reused, true);
  assert.equal(executions, 1);
  await fs.writeFile(path.join(directory, 'code.ts'), 'two');
  assert.equal(JSON.parse((await byId()).content).reused, false, 'Stale receipts execute the saved command against current files.');
  await fs.mkdir(path.join(directory, 'node_modules'));
  await fs.writeFile(path.join(directory, 'node_modules/.package-lock.json'), 'changed dependency receipt');
  assert.equal(JSON.parse((await execute()).content).reused, false);
  assert.equal(executions, 3);
  failing = true;
  assert.equal((await run.execute({
    arguments: { command: 'test fixture', reuse: false },
    context,
  })).isError, true);
  assert.equal((await execute()).isError, true);
  assert.equal(executions, 5);
  await assert.rejects(run.execute({
    arguments: { verificationId: records[0].id },
    context,
  }), /explicit reuse/);
  await assert.rejects(run.execute({
    arguments: { command: 'check', verificationId: records[0].id, reuse: true },
    context,
  }), /exactly one/);
  await assert.rejects(run.execute({
    arguments: { verificationId: 'unknown', reuse: true },
    context,
  }), /No such verification/);
  failing = false;
  const longCommand = 'check '.repeat(1000);
  await run.execute({
    arguments: { command: longCommand },
    context,
  });
  const previews = JSON.parse((await list.execute({
    arguments: {},
    context,
  })).content);
  const long = previews.find((record: { commandBytes: number }) => record.commandBytes === Buffer.byteLength(longCommand));
  assert.equal(long.command.length, 180);
  assert.equal(JSON.parse((await run.execute({
    arguments: { verificationId: long.id, reuse: true },
    context,
  })).content).reused, true);
  assert.equal(executions, 6);
});
