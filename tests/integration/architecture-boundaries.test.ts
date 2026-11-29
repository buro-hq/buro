import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { createApplication } from '../../modules/application/create-application.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { modelTransports } from '../../modules/models/transports.ts';
import { ModelRegistry } from '../../modules/models/model-registry.ts';
import { SessionService } from '../../modules/sessions/session-service.ts';
import { ConversationStore } from '../../modules/sessions/conversation-store.ts';
import { ActivityLog } from '../../modules/sessions/activity-log.ts';
import { ToolRegistry } from '../../modules/tools/tool-registry.ts';
import { UsageService } from '../../modules/usage/service.ts';
import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { EventBus } from '../../modules/events/event-bus.ts';
import { WorkspaceEvidence } from '../../modules/sessions/observations.ts';
import { reviewRun } from '../../modules/runs/review.ts';
import { apiMethods } from '../../modules/api/dispatch.ts';
import { captureGitTree } from '../../modules/repositories/snapshot.ts';
import { progressNote } from '../../modules/sessions/progress.ts';

const done = (content = 'Done') => ({ model: 'fixture', finish: 'stop', message: { role: 'assistant', content } });
const fixture = async (t, transports, storage?) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-architecture-boundaries-'));
  const app = await createApplication({
    directory: path.join(directory, 'data'),
    transports,
    storage,
  });
  t.after(async () => {
    await app.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  return { directory, app };
};

test('review and progress retain command evidence from an independently named tool, including cached checks', async () => {
  let turns = 0;
  const command = { command: 'npm test', exitCode: 0, failed: false, verificationId: 'check', reused: true, tree: 'tree', unchanged: true };
  const sessions = {
    async get() {
      return { id: 'executor', modelId: 'fixture' };
    },
    async list() {
      return [{ id: 'executor' }, { id: 'review', parentId: 'executor' }];
    },
    async create() {
      return { ok: true, sessionId: 'review' };
    },
    async run() {
      return { ok: true, sessionId: 'review', text: ++turns === 1
        ? 'Checked'
        : JSON.stringify({
            summary: 'Checked',
            findings: [],
          }) };
    },
    async close() {},
  };
  const result = await reviewRun({
    sessions,
    activity: { async list() {
      return [{ type: 'tool.completed', sessionId: 'review', data: { call: { name: 'extension_check', arguments: { verificationId: 'check' } }, result: { content: '', command } } }];
    } },
    run: { id: 'run', sessionId: 'executor', workspace: '.', base: 'HEAD', projectId: 'project' },
    prompt: 'Review',
    result: { ok: true, sessionId: 'executor', text: 'Done' },
    configuration: { participants: [{ name: 'Review', instructions: '' }] },
    signal: AbortSignal.timeout(5000),

    async update() {},
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.reviews[0].commands, [command]);
  const note = progressNote([
    { role: 'assistant', content: '', toolCalls: [{ id: 'check', name: 'extension_check', arguments: { verificationId: 'check' } }] },
    { role: 'tool', content: '{}', toolCallId: 'check', observation: { inputHash: 'one', resultHash: 'one', isError: false, command } },
  ], 4096);
  assert.match(note, /npm test/);
  assert.match(note, /"reused":true/);
});

test('built-in and extension connections obey the same host resource limit', async (t) => {
  const barrier = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const endpoint = async () => {
    active++;
    peak = Math.max(peak, active);
    entered.resolve();
    await barrier.promise;
    active--;
    return new Response(JSON.stringify({
      done: true,
      done_reason: 'stop',
      model: 'fixture',
      message: { role: 'assistant', content: 'Done' },
    }) + '\n');
  };
  const f = await fixture(t, [...modelTransports({
    fetch: endpoint,
  }), { id: 'custom', create: ({ configuration }) => new ModelBackend({
    provider: { id: configuration.id, revision: configuration.revision, local: true, async complete() {
      await endpoint();
      return done();
    } },
  }) }]);
  for (const transport of ['ollama', 'custom'])
    assert.equal((await f.app.modelConfigurations.save({
      configuration: { id: transport, name: transport, transport, model: 'fixture', endpoint: 'http://127.0.0.1:1', capacity: 1, resourceGroup: 'gpu', resourceCapacity: 1 },
    })).ok, true);
  const sessions = await Promise.all(['ollama', 'custom'].map((modelId) => f.app.sessions.create({
    modelId,
  })));
  const pending = sessions.map((session) => f.app.sessions.run({
    sessionId: session.sessionId,
    input: 'Complete',
    workspace: f.directory,
  }));
  try {
    await entered.promise;
    await delay(25);
    assert.equal(peak, 1);
  } finally {
    barrier.resolve();
  }
  assert.ok((await Promise.all(pending)).every((result) => result.ok));
  assert.equal(peak, 1);
});

test('API retains and validates declared extension options and rejects unknown root fields', async (t) => {
  let received;
  const schema = z.strictObject({
    region: z.enum(['eu', 'us']),
  });
  const f = await fixture(t, [{
    id: 'custom',
    optionsSchema: z.toJSONSchema(schema),
    normalize(configuration) {
      const parsed = schema.safeParse(configuration.options);
      return parsed.success ? { ok: true, configuration: { ...configuration, options: parsed.data } } : { ok: false, error: 'Choose an available region.' };
    },
    create({ configuration }) {
      received = configuration;
      return { id: configuration.id, revision: configuration.revision, async complete() {
        throw new Error('No inference');
      } };
    },
  }]);
  const api = apiMethods(f.app);
  const configuration = { id: 'custom', name: 'Custom', transport: 'custom', model: 'fixture' };
  await assert.rejects(api['models.save']({
    configuration: { ...configuration, region: 'eu' },
  }), /Unrecognized key/);
  assert.equal((await api['models.save']({
    configuration: { ...configuration, options: { region: 'eu' } },
  })).ok, true);
  assert.deepEqual(received.options, {
    region: 'eu',
  });
  assert.deepEqual((await api['models.list']({}))[0].options, {
    region: 'eu',
  });
  assert.deepEqual((await api['models.transports']({}))[0].optionsSchema, z.toJSONSchema(schema));
  assert.equal((await api['models.save']({
    configuration: { ...configuration, options: { region: 'unknown' } },
  })).ok, false);
  assert.deepEqual(received.options, {
    region: 'eu',
  }, 'An invalid edit never reaches construction.');
});

test('loading old native settings then saving explicit UI defaults retains the backend and revision', async (t) => {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  const configuration = { id: 'native', name: 'Native', transport: 'codex', model: 'fixture', contextTokens: 32768, outputTokens: 8192, local: true, thinking: true, revision: 'saved', nativeProcessReuse: true };
  await storage.records('model-connections').save({
    id: 'native',
    configuration,
  });
  const f = await fixture(t, modelTransports({
    fetch: async () => {
      throw new Error('No network');
    },
  }), storage);
  const loaded = (await f.app.modelConfigurations.list()).find((item) => item.id === 'native');
  assert.ok(loaded);
  assert.deepEqual(loaded.options, {
    processReuse: true,
    threadReuse: false,
  });
  assert.equal('nativeProcessReuse' in loaded, false);
  const before = f.app.models.get({
    id: 'native',
  }).backend;
  assert.equal((await f.app.modelConfigurations.save({
    configuration: { id: 'native', name: 'Renamed', transport: 'codex', model: 'fixture', endpoint: '', options: { threadReuse: false, processReuse: true }, contextHeadroom: 0.25 },
  })).ok, true);
  const after = f.app.models.get({
    id: 'native',
  }).backend;
  assert.equal(after.revision, before.revision);
  assert.equal(after, before);
});

test('snapshot cancellation isolates readers and joins capture when its final reader leaves', async () => {
  const entered = Promise.withResolvers<void>();
  let captureSignal: AbortSignal | undefined;
  let joined = false;
  const evidence = new WorkspaceEvidence(async (_workspace, signal) => {
    captureSignal = signal;
    entered.resolve();
    try {
      await delay(10000, undefined, {
        signal,
      });
      return 'tree';
    } finally {
      joined = true;
    }
  });
  const one = new AbortController();
  const two = new AbortController();
  const first = evidence.snapshot('workspace', false, one.signal);
  const second = evidence.snapshot('workspace', false, two.signal);
  const firstRejected = assert.rejects(first, {
    name: 'AbortError',
  });
  const secondRejected = assert.rejects(second, {
    name: 'AbortError',
  });
  await entered.promise;
  one.abort();
  await firstRejected;
  assert.equal(captureSignal!.aborted, false);
  two.abort();
  await secondRejected;
  assert.equal(captureSignal!.aborted, true);
  assert.equal(joined, true);
  await evidence.close();
});

for (const dispatched of [false, true])
  test(`interrupt during ${dispatched ? 'post-tool' : 'pre-tool'} capture joins work and preserves completed tool results`, {
    timeout: 5000,
  }, async () => {
    const storage = new SqliteStorage({
      filename: ':memory:',
    });
    const entered = Promise.withResolvers<void>();
    const models = new ModelRegistry();
    let executed = false;
    let joined = false;
    models.register({
      id: 'fixture',
      name: 'Fixture',
      model: 'fixture',
      contextTokens: 32768,
      outputTokens: 1024,
      backend: new ModelBackend({
        provider: { id: 'fixture', revision: 'one', local: true, async complete() {
          return { model: 'fixture', finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'observe', name: 'observe', arguments: {} }] } };
        } },
      }),
    });
    const tools = new ToolRegistry();
    tools.register({
      effect: dispatched ? 'write' : 'read',
      definition: { name: 'observe', description: 'Fixture', parameters: {} },
      async execute() {
        executed = true;
        return { content: 'Observed' };
      },
    });
    const sessions = new SessionService({
      store: new ConversationStore({
        storage,
      }),
      models,
      tools,
      activity: new ActivityLog({
        store: storage.records('activity'),
      }),
      events: new EventBus(),
      workspaceState: async (_workspace, signal) => {
        entered.resolve();
        try {
          await delay(10000, undefined, {
            signal,
          });
          return 'tree';
        } finally {
          joined = true;
        }
      },
    });
    try {
      const created = await sessions.create();
      const pending = sessions.run({
        sessionId: created.sessionId,
        input: 'Observe',
        workspace: '.',
      });
      await entered.promise;
      sessions.interrupt({
        sessionId: created.sessionId,
      });
      await sessions.close();
      assert.equal((await pending).interrupted, true);
      assert.equal(joined, true);
      assert.equal(executed, dispatched);
      if (dispatched) {
        const history = await sessions.history({
          sessionId: created.sessionId,
        });
        assert.equal(history.messages.at(-1)?.role, 'tool');
        assert.equal(history.messages.at(-1)?.content, 'Observed');
      }

      const controller = new AbortController();
      controller.abort();
      await assert.rejects(captureGitTree({
        workspace: '.',
        base: 'HEAD',
        signal: controller.signal,
      }), {
        name: 'AbortError',
      });
    } finally {
      await sessions.close();
      await models.close();
      await storage.close();
    }
  });

const run = (id = 'run', previousRunId?) => ({ id, previousRunId, budgetRootId: 'run', taskId: 'task', projectId: 'project', sessionId: id, workspace: '/unused', base: 'HEAD', status: 'running', createdAt: 'now', options: { budget: { maxRequests: 1000 } } });
const row = (id, runId = 'run') => ({ id, requestId: id, attempt: 0, sessionId: 'session', runId, modelId: 'model', model: 'model', revision: 'one', scope: 'prompt', pricing: { inputPerMillion: 1, outputPerMillion: 1 }, status: 'running', createdAt: 'now' });
const reservation = { inputTokens: 100, outputTokens: 10, bounded: true };

test('budget admission and summaries read each historical attempt once per service lifetime', async () => {
  for (const size of [120, 240]) {
    const storage = new SqliteStorage({
      filename: ':memory:',
    });
    const store = storage.records('usage');
    let returned = 0;
    let queries = 0;
    let membershipQueries = 0;
    const runs = [run()];
    const input = {
      store: { get: (id) => store.get(id), save: (value) => store.save(value), async list(input) {
        const rows = await store.list(input);
        returned += rows.length;
        queries++;
        return rows;
      } },
      runs: { async get({ id }) {
        return runs.find((run) => run.id === id);
      }, async list({ budgetRootId }) {
        membershipQueries++;
        return runs.filter((run) => run.budgetRootId === budgetRootId);
      } },
      sessions: { async list() {
        return [];
      } },
      events: new EventBus(),
    };
    try {
      await store.save({
        ...row('saved'),
        status: 'completed',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const service = new UsageService(input);
      for (let index = 0;
        index < size;
        index++) {
        const attempt = row(String(index));
        await service.record(attempt, reservation);
        await service.record({
          ...attempt,
          status: 'completed',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        const summary = await service.summary({
          runId: 'run',
        });
        assert.equal(summary.budget!.requests, index + 2);
      }
      assert.equal(returned, 1);
      assert.equal(queries, 1);
      assert.equal(membershipQueries, 1);
      runs.push(run('new-sibling', 'run'));
      await service.record(row('sibling', 'new-sibling'), reservation);
      const live = await service.summary({
        runId: 'new-sibling',
        includePrevious: true,
      });
      const restarted = await new UsageService(input).summary({
        runId: 'new-sibling',
        includePrevious: true,
      });
      assert.ok(Math.abs(restarted.budget!.allocatedCost! - live.budget!.allocatedCost!) < 1e-12);
      assert.deepEqual({
        ...restarted,
        budget: undefined,
      }, {
        ...live,
        budget: undefined,
      });
      assert.deepEqual({
        ...restarted.budget,
        allocatedCost: undefined,
      }, {
        ...live.budget,
        allocatedCost: undefined,
      });
      assert.equal(live.budget!.requests, size + 2);
      assert.equal(live.budget!.heldCost, 0.00011);
    } finally {
      await storage.close();
    }
  }
});

test('unmetered legacy usage cannot disappear after a denied admission and restart', async () => {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  const store = storage.records('usage');
  const input = { store, runs: { async get() {
    return run();
  }, async list() {
    return [run()];
  } }, sessions: { async list() {
    return [{ id: 'session', usage: { inputTokens: 100, outputTokens: 5 } }];
  } }, events: new EventBus() };
  try {
    const first = new UsageService(input);
    await assert.rejects(first.record(row('denied'), reservation), /Earlier usage/);
    assert.deepEqual((await store.get('denied')).priorUsage, {
      inputTokens: 100,
      outputTokens: 5,
    });
    const restarted = new UsageService(input);
    await assert.rejects(restarted.record(row('also-denied'), reservation), /Earlier usage/);
    const summary = await restarted.summary({
      runId: 'run',
    });
    assert.equal(summary.budget!.unknownCost, true);
    assert.equal(summary.budget!.requests, 0);
    assert.equal(summary.untrackedSessions, 1);
    assert.deepEqual(summary.usage, {
      inputTokens: 100,
      outputTokens: 5,
    });
  } finally {
    await storage.close();
  }
});

test('canceled Git capture joins its child before removing the private index', {
  timeout: 5000,
}, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-snapshot-child-'));
  const trace = path.join(directory, 'child.json');
  const binary = path.join(directory, 'git');
  const originalPath = process.env.PATH;
  const controller = new AbortController();
  let child: { pid: number; index: string } | undefined;
  try {
    await fs.writeFile(binary, '#!' + process.execPath + '\n' + `
      if (process.argv.includes('--get-regexp')) process.exit(1);
      if (!process.argv.includes('add')) process.exit(0);
      require('node:fs').writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ pid: process.pid, index: process.env.GIT_INDEX_FILE }));
      setInterval(() => {}, 1000);
    `, {
      mode: 0o700,
    });
    process.env.PATH = directory + path.delimiter + originalPath;
    const capture = captureGitTree({
      workspace: directory,
      base: 'HEAD',
      signal: controller.signal,
    });
    const rejected = assert.rejects(capture, {
      name: 'AbortError',
    });
    for (let index = 0; index < 100; index++) {
      const content = await fs.readFile(trace, 'utf8').catch(() => '');
      if (content) {
        child = JSON.parse(content);
        break;
      }

      await delay(10);
    }
    assert.ok(child, 'The capture must be interrupted during its actual Git add process.');
    controller.abort();
    await rejected;
    assert.throws(() => process.kill(child.pid, 0), {
      code: 'ESRCH',
    });
    await assert.rejects(fs.stat(path.dirname(child.index)), {
      code: 'ENOENT',
    });
  } finally {
    controller.abort();
    process.env.PATH = originalPath;
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  }
});
