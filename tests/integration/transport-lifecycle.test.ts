import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelAdmission } from '../../modules/models/admission.ts';
import { modelTransports } from '../../modules/models/transports.ts';
import { CodexBackend } from '../../modules/engines/codex-backend.ts';
import { ModelRegistry } from '../../modules/models/model-registry.ts';
import type { BackendRequest } from '../../modules/engines/backend.ts';
import type { ModelConfiguration } from '../../modules/models/model-configuration.ts';

const request = (workspace = '.', sessionId = 'session'): BackendRequest => ({
  requestId: sessionId,
  sessionId,
  workspace,
  messages: [{ role: 'user', content: 'Complete the fixture' }],
  tools: [],
  model: 'fixture',
  schema: undefined,
  contextTokens: 8192,
  maxOutputTokens: 100,
  signal: AbortSignal.timeout(5000),
  onProgress() {},
  async executeTool() { throw new Error('No tools'); },
});
const configuration = (id: string): ModelConfiguration => ({
  id,
  name: id,
  revision: 'one',
  transport: 'ollama',
  model: 'fixture',
  endpoint: 'http://127.0.0.1:1',
  local: true,
  contextTokens: 8192,
  outputTokens: 100,
  capacity: 1,
});

test('removing one model alias does not retire a backend still owned by another alias', async () => {
  const models = new ModelRegistry();
  const admission = new ModelAdmission();
  let retired = 0;
  let closed = 0;
  const backend = {
    id: 'shared',
    revision: 'one',
    async complete() { throw new Error('No inference'); },
    retire() { retired++; },
    async close() { closed++; },
  };
  for (const id of ['one', 'two'])
    models.register({
      id,
      name: id,
      backend: admission.bind({
        configuration: configuration(id),
        backend,
        defaultCapacity: 1,
      }),
      model: 'fixture',
      contextTokens: 8192,
      outputTokens: 100,
    });
  models.remove({
    id: 'one',
  });
  assert.equal(retired, 0);
  models.register({
    id: 'two',
    name: 'Two',
    backend: { id: 'replacement', revision: 'two', async complete() { throw new Error('No inference'); } },
    model: 'fixture',
    contextTokens: 8192,
    outputTokens: 100,
  });
  assert.equal(retired, 1);
  await models.close();
  assert.equal(closed, 1, 'The replaced owned backend still closes exactly once.');
});
const admissionFixture = () => {
  const blocked = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const factory = modelTransports({
    fetch: async (_url, options) => {
      if (options?.method !== 'POST')
        return Response.json({
          models: [{ name: 'fixture' }],
        });

      active++;
      peak = Math.max(peak, active);
      entered.resolve();
      await blocked.promise;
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
  const admitted = { ...factory, create(input: Parameters<typeof factory.create>[0]) {
    const backend = factory.create(input);
    return input.purpose === 'catalogue'
      ? backend
      : admission.bind({
          configuration: input.configuration,
          backend,
          defaultCapacity: 1,
        });
  } };
  return { factory: admitted, blocked, entered, peak: () => peak };
};

test('replacing a connection preserves admission while the previous backend is busy', async () => {
  const f = admissionFixture();
  const original = f.factory.create({
    configuration: configuration('one'),
  });
  original.activate?.();
  const first = original.complete(request());
  await f.entered.promise;
  const replacement = f.factory.create({
    configuration: { ...configuration('one'), name: 'Renamed', revision: 'two' },
  });
  replacement.activate?.();
  const second = replacement.complete(request('.', 'other'));
  try {
    await delay(20);
    assert.equal(f.peak(), 1);
  } finally {
    f.blocked.resolve();
    await Promise.all([first, second]);
  }
  assert.equal(f.peak(), 1);
});

test('draft catalogue reads and invalid drafts cannot change live resource capacity', async () => {
  const f = admissionFixture();
  const shared = { resourceGroup: 'gpu', resourceCapacity: 1 };
  const original = f.factory.create({
    configuration: { ...configuration('one'), ...shared },
  });
  const alias = f.factory.create({
    configuration: { ...configuration('two'), ...shared },
  });
  original.activate?.();
  alias.activate?.();
  const first = original.complete(request());
  await f.entered.promise;
  const draft = f.factory.create({
    configuration: { ...configuration('one'), ...shared, resourceCapacity: 99, capacity: 99 },
    purpose: 'catalogue',
  });
  await draft.listModels!({
    signal: AbortSignal.timeout(5000),
  });
  assert.throws(() => f.factory.create({
    configuration: { ...configuration('one'), ...shared, resourceCapacity: 99, endpoint: 'invalid' },
  }), /endpoint/i);
  const second = alias.complete(request('.', 'other'));
  try {
    await delay(20);
    assert.equal(f.peak(), 1);
  } finally {
    f.blocked.resolve();
    await Promise.all([first, second]);
  }
  assert.equal(f.peak(), 1);
});

const nativeFixture = async (t: { after(callback: () => Promise<void>): void }, hold = false, capacity = hold ? 1 : 2) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-native-lifecycle-'));
  const trace = path.join(directory, 'rpc.jsonl');
  const backend = new CodexBackend({
    id: 'native',
    revision: 'one',

    executable: process.execPath,
    args: [fileURLToPath(new URL('../fixtures/native-efficiency.cjs', import.meta.url)), trace, ...(hold ? ['--hold'] : [])],
    capacity,
    reuseProcess: !hold,
  });
  t.after(async () => {
    await backend.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  return { directory, trace, backend };
};

test('a reused native conversation rejects overlapping turns before sharing controller state', async (t) => {
  const f = await nativeFixture(t);
  await f.backend.complete(request(f.directory));
  const results = await Promise.allSettled([
    f.backend.complete(request(f.directory)),
    f.backend.complete(request(f.directory)),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.match(String(rejected?.reason), /already running/);
  assert.equal(rejected?.reason.outcome, 'not-dispatched');
  const rows = (await fs.readFile(f.trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.filter((row) => row.method === 'turn/start').length, 2);
});

test('shutdown during idle-controller eviction cannot spawn a replacement after close', async (t) => {
  const f = await nativeFixture(t, false, 1);
  await f.backend.complete(request(f.directory));
  const pending = f.backend.complete(request(f.directory, 'replacement'));
  const rejected = assert.rejects(pending, /backend is closed/);
  await Promise.resolve();
  await f.backend.close();
  await rejected;
  const rows = (await fs.readFile(f.trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(new Set(rows.map((row) => row.pid)).size, 1);
});

test('close terminates an active unpooled native process and rejects queued work without spawning', async (t) => {
  const f = await nativeFixture(t, true);
  const first = f.backend.complete(request(f.directory));
  const second = f.backend.complete(request(f.directory, 'other'));
  const settled = Promise.allSettled([first, second]);
  let rows: { pid: number; method: string }[] = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    const content = await fs.readFile(f.trace, 'utf8').catch(() => '');
    rows = content.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    if (rows.some((row) => row.method === 'turn/start'))
      break;

    await delay(10);
  }
  assert.ok(rows.some((row) => row.method === 'turn/start'));
  const closingAt = performance.now();
  await f.backend.close();
  const results = await settled;
  assert.ok(performance.now() - closingAt < 2000, 'Shutdown must finish pending work before its five-second request timeout.');
  assert.ok(results.every((result) => result.status === 'rejected'));
  assert.match(String(results[1].status === 'rejected' && results[1].reason), /backend is closed/);
  assert.equal(results[1].status === 'rejected' && results[1].reason.outcome, 'not-dispatched');
  assert.throws(() => process.kill(rows[0].pid, 0), {
    code: 'ESRCH',
  });
  const after = (await fs.readFile(f.trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(new Set(after.map((row) => row.pid)).size, 1);
  await assert.rejects(f.backend.listModels({
    signal: AbortSignal.timeout(5000),
  }), /backend is closed/);
});
