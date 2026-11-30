import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ModelMessage, ModelProvider } from '../../agent/contracts/model.ts';
import type { UsageAttempt, Run, SessionMessage } from '#shared/contracts';

import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { UsageService } from '../../modules/usage/service.ts';
import { EventBus } from '../../modules/events/bus.ts';
import { createApplication } from '../../modules/application/create-application.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { ProviderFailure } from '../../agent/contracts/provider-errors.ts';
import { OpenAICompatibleProvider } from '../../agent/providers/openai-compatible.ts';
import { OllamaProvider } from '../../agent/providers/ollama.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { projectContext } from '../../modules/sessions/context.ts';
import { repeatedObservation, WorkspaceEvidence } from '../../modules/sessions/observations.ts';

const run = (id = 'run', previousRunId?: string): Run => ({ id, previousRunId, budgetRootId: 'run', taskId: 'task', projectId: 'project', sessionId: id, workspace: '/unused', base: 'HEAD', status: 'running', createdAt: '2026-11-29', options: { budget: { maxRequests: 2, maxCostUsd: 0.03 } } });
const attempt = (id: string, runId = 'run'): UsageAttempt => ({ id, requestId: id, attempt: 0, sessionId: id, runId, modelId: 'model', model: 'model', revision: 'one', scope: 'prompt', pricing: { inputPerMillion: 1, outputPerMillion: 1 }, status: 'running', createdAt: '2026-11-29' });
const reserve = { inputTokens: 10000, outputTokens: 10000, bounded: true };
const metering = (t: { after(callback: () => Promise<void>): void }, runs = [run()]) => {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  t.after(() => storage.close());
  const store = storage.records<UsageAttempt>('usage');
  const input = { store, runs: { get: async ({ id }: { id: string }) => runs.find((run) => run.id === id), list: async () => runs }, sessions: { list: async () => [] }, events: new EventBus() };
  return { service: new UsageService(input), store, input, runs };
};

test('one atomic reservation pool prevents parallel collaborators from overspending and survives service restart', async (t) => {
  const f = metering(t);
  const rows = await Promise.allSettled([f.service.record(attempt('one'), reserve), f.service.record(attempt('two'), reserve)]);
  assert.equal(rows.filter((row) => row.status === 'fulfilled').length, 1);
  assert.equal((await f.store.get('two'))!.outcome, 'not-dispatched');
  await f.service.record({
    ...attempt('one'),
    status: 'failed',
    outcome: 'unknown',
  });
  const restarted = new UsageService(f.input);
  await assert.rejects(restarted.record(attempt('three'), reserve), /shared dollar budget/);
  const summary = await restarted.summary({
    runId: 'run',
  });
  assert.equal(summary.budget!.heldCost, 0.02);
  assert.equal(summary.budget!.requests, 1);
  assert.equal(summary.budget!.allocatedCost, 0.02);
});

test('reported usage releases unused reservation and cannot reprice its original snapshot', async (t) => {
  const f = metering(t);
  await f.service.record(attempt('one'), reserve);
  await f.service.record({
    ...attempt('one'),
    pricing: { inputPerMillion: 100, outputPerMillion: 100 },
    status: 'completed',
    usage: { inputTokens: 100, outputTokens: 20 },
  });
  await f.service.record(attempt('two'), reserve);
  const summary = await f.service.summary({
    runId: 'run',
  });
  assert.equal((await f.store.get('one'))!.pricing!.inputPerMillion, 1);
  assert.equal(summary.budget!.allocatedCost, 0.02012);
  assert.equal(summary.budget!.heldCost, 0.02);
});

test('a failed durable write cannot admit spend by releasing a cached reservation', async (t) => {
  const f = metering(t);
  const save = f.store.save.bind(f.store);
  let fail = true;
  f.store.save = async (row) => {
    if (fail)
      throw new Error('Fixture storage failure');

    return save(row);
  };
  await assert.rejects(f.service.record(attempt('one'), reserve), /storage failure/);
  assert.equal((await f.service.summary({
    runId: 'run',
  })).budget!.requests, 0);
  fail = false;
  await f.service.record(attempt('one'), reserve);
  fail = true;
  await assert.rejects(f.service.record({
    ...attempt('one'),
    status: 'completed',
    usage: { inputTokens: 1, outputTokens: 1 },
  }), /storage failure/);
  fail = false;
  assert.equal((await f.service.summary({
    runId: 'run',
  })).budget!.heldCost, 0.02);
  await assert.rejects(f.service.record(attempt('two'), reserve), /shared dollar budget/);
  await f.service.record({
    ...attempt('one'),
    status: 'completed',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  assert.equal((await f.service.summary({
    runId: 'run',
  })).budget!.heldCost, 0);
});

test('linked successors and sibling attempts share the same admission count', async (t) => {
  const runs = [run(), run('second', 'run'), run('sibling', 'run')];
  for (const current of runs)
    current.options = { budget: { maxRequests: 2 } };
  const f = metering(t, runs);
  await f.service.record(attempt('root'), reserve);
  await f.service.record({
    ...attempt('root'),
    status: 'completed',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const results = await Promise.allSettled([f.service.record(attempt('second', 'second'), reserve), f.service.record(attempt('sibling', 'sibling'), reserve)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal((await f.service.summary({
    runId: 'sibling',
  })).budget!.requests, 2);
});

test('native dollar allowance and missing prices fail before dispatch without creating unknown spend', async (t) => {
  const f = metering(t);
  await assert.rejects(f.service.record({
    ...attempt('native'),
    scope: 'native-turn',
  }, {
    ...reserve,
    bounded: false,
  }), /Native turns/);
  await assert.rejects(f.service.record({
    ...attempt('unpriced'),
    pricing: undefined,
  }, reserve), /configured input/);
  const summary = await f.service.summary({
    runId: 'run',
  });
  assert.equal(summary.unknownAttempts, 0);
  assert.equal(summary.budget!.requests, 0);
});

const appFixture = async (t: { after(callback: () => Promise<void>): void }, complete: ModelProvider['complete']) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-work-budget-'));
  const source = path.join(directory, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'code.txt'), 'original');
  await safeGit(['init', '-q'], {
    cwd: source,
  });
  await safeGit(['add', '.'], {
    cwd: source,
  });
  await safeGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture'], {
    cwd: source,
  });
  const app = await createApplication({
    directory: path.join(directory, 'state'),
    transports: [{ id: 'fixture', create: ({ configuration }) => new ModelBackend({
      provider: { id: configuration.id, revision: configuration.revision, local: true, complete },
      retries: 2,
      retryDelayMs: 0,
    }) }],
  });
  t.after(async () => {
    await app.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  await app.modelConfigurations.save({
    configuration: { id: 'fixture', transport: 'fixture', name: 'Fixture', model: 'fixture', pricing: { inputPerMillion: 1, outputPerMillion: 1 } },
    default: true,
  });
  const connected = await app.projects.connect({
    root: source,
  });
  const task = await app.tasks.create({
    projectId: connected.project!.id,
    title: 'Work',
    description: 'Finish the work',
  });
  return { app, source, task };
};
const answer = () => ({ model: 'fixture', finish: 'stop' as const, message: { role: 'assistant' as const, content: 'Done' }, usage: { inputTokens: 10, outputTokens: 1 } });

for (const transport of ['openai-compatible', 'ollama'])
  test(`${transport}: malformed tool arguments retain reported usage and release only settled reservations before retry`, async (t) => {
    let calls = 0;
    const fetch = async () => {
      const count = ++calls;
      const malformed = count === 1;
      if (transport === 'ollama')
        return new Response(JSON.stringify({
          done: true,
          done_reason: 'stop',
          prompt_eval_count: count * 100,
          prompt_eval_cached_count: count * 80,
          eval_count: count * 10,
          message: malformed
            ? { role: 'assistant', content: '', tool_calls: [{ function: { name: 'must_not_run', arguments: '{broken' } }] }
            : { role: 'assistant', content: 'Done' },
        }) + '\n');

      return new Response('data: ' + JSON.stringify({
        choices: [{ index: 0, finish_reason: malformed ? 'tool_calls' : 'stop', delta: malformed
          ? { tool_calls: [{ index: 0, id: 'invalid-call', function: { name: 'must_not_run', arguments: '{broken' } }] }
          : { content: 'Done' } }],
        usage: { prompt_tokens: count * 100, prompt_tokens_details: { cached_tokens: count * 80 }, completion_tokens: count * 10 },
      }) + '\n\ndata: [DONE]\n\n');
    };
    const options = { id: 'fixture', revision: 'one', local: true, endpoint: 'http://127.0.0.1:1', fetch };
    const provider = transport === 'ollama' ? new OllamaProvider(options) : new OpenAICompatibleProvider(options);
    const f = await appFixture(t, (request) => provider.complete(request));
    const started = await f.app.runs.start({
      taskId: f.task.id,
      options: { budget: { maxRequests: 2, maxCostUsd: 1 } },
    });
    const finished = await f.app.runs.wait({
      id: started.run!.id,
    });
    assert.equal(finished!.status, 'completed');
    assert.equal(calls, 2);
    const attempts = await f.app.usage.list({
      runId: finished!.id,
    });
    assert.deepEqual(attempts.map((row) => row.status), ['failed', 'completed']);
    assert.equal(attempts[0].errorCode, 'MODEL_INVALID_RESPONSE');
    assert.deepEqual(attempts[0].usage, {
      inputTokens: 100,
      cachedInputTokens: 80,
      outputTokens: 10,
    });
    assert.deepEqual(attempts[1].usage, {
      inputTokens: 200,
      cachedInputTokens: 160,
      outputTokens: 20,
    });
    const summary = await f.app.usage.summary({
      runId: finished!.id,
    });
    assert.equal(summary.unknownAttempts, 0);
    assert.equal(summary.partial, false);
    assert.equal(summary.budget!.heldCost, 0);
    assert.equal((await f.app.activity.list({
      runId: finished!.id,
    })).some((row) => row.type === 'tool.started'), false, 'Malformed proposals never execute a tool.');
  });

test('partial terminal usage stays partial and retains its unknown output reservation', async (t) => {
  const provider = new OpenAICompatibleProvider({
    id: 'fixture',
    revision: 'one',
    local: true,

    endpoint: 'http://127.0.0.1:1',
    fetch: async () => new Response('data: ' + JSON.stringify({
      choices: [{ index: 0, finish_reason: 'tool_calls', delta: { tool_calls: [{ index: 0, id: 'broken', function: { name: 'must_not_run', arguments: '{broken' } }] } }],
      usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 80 },
    }) + '\n\ndata: [DONE]\n\n'),
  });
  const f = await appFixture(t, (request) => provider.complete(request));
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 1, maxCostUsd: 1 } },
  });
  const finished = await f.app.runs.wait({
    id: started.run!.id,
  });
  assert.equal(finished!.status, 'failed');
  const attempts = await f.app.usage.list({
    runId: finished!.id,
  });
  assert.deepEqual(attempts[0].usage, {
    inputTokens: 100,
    cachedInputTokens: 80,
  });
  assert.equal(attempts[0].usage!.outputTokens, undefined);
  const summary = await f.app.usage.summary({
    runId: finished!.id,
  });
  assert.equal(summary.partial, true);
  assert.ok(summary.budget!.heldCost > 0);
  assert.equal(summary.budget!.requests, 1);
});

test('coordinator and two collaborators cannot exceed a shared run budget with larger per-child allowances', async (t) => {
  let calls = 0;
  const f = await appFixture(t, async (request) => {
    calls++;
    if (request.messages.at(-1)!.content.startsWith('Helper'))
      return answer();

    return { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [1, 2].map((index) => ({ id: `child-${index}`, name: 'session_start', arguments: { input: `Helper ${index}`, tools: [], maxRequests: 8 } })) } };
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 2 } },
  });
  const finished = await f.app.runs.wait({
    id: started.run!.id,
  });
  assert.equal(finished!.status, 'failed');
  assert.match(finished!.error!, /shared model-attempt budget/);
  assert.equal(calls, 2);
  assert.equal((await f.app.usage.summary({
    runId: finished!.id,
  })).budget!.requests, 2);
  assert.equal((await f.app.sessions.list({
    runId: finished!.id,
  })).length, 3);
  const status = await f.app.tools.execute({
    name: 'session_status',
    arguments: {},
    context: { runId: finished!.id, sessionId: finished!.sessionId, workspace: finished!.workspace, signal: AbortSignal.timeout(5000) },
  });
  const recovered = JSON.parse(status.content);
  assert.equal(recovered.total, 3);
  assert.equal(recovered.sessions.filter((session: { parentId?: string }) => session.parentId === finished!.sessionId).length, 2);
  const child = recovered.sessions.find((session: { parentId?: string }) => session.parentId === finished!.sessionId);
  const observed = await f.app.tools.execute({
    name: 'work_read',
    arguments: {},
    context: { sessionId: child.sessionId, workspace: finished!.workspace, signal: AbortSignal.timeout(5000) },
  });
  const budget = JSON.parse(observed.content).budget;
  assert.equal(budget.requests, 2, 'A collaborator sees the shared allocation, not only its own calls.');
  assert.deepEqual(budget.limits, {
    maxRequests: 2,
  });
});

test('a reserved collaborator report cannot dispatch beyond the shared request budget', async (t) => {
  let calls = 0;
  const f = await appFixture(t, async () => {
    calls++;
    return calls === 1 ? answer() : { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'inspect', name: 'inspect', arguments: {} }] } };
  });
  f.app.tools.register({
    effect: 'read',
    definition: { name: 'inspect', description: 'Inspect fixture', parameters: {} },
    async execute() { return { content: 'Observed evidence' }; },
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 2 } },
  });
  const main = (await f.app.runs.wait({
    id: started.run!.id,
  }))!;
  const created = await f.app.tools.execute({
    name: 'session_start',
    arguments: { input: 'Inspect and report', maxRequests: 4, reportRequests: 3, tools: ['inspect'] },
    context: { runId: main.id, sessionId: main.sessionId, workspace: main.workspace, signal: AbortSignal.timeout(5000) },
  });
  const childId = JSON.parse(created.content).sessionId;
  const child = (await f.app.sessions.wait({
    id: childId,
  })).session!;
  assert.equal(child.errorCode, 'WORK_BUDGET_EXHAUSTED');
  assert.equal(child.result, undefined);
  assert.equal(calls, 2, 'Reserving a report does not grant another physical attempt.');
  assert.equal((await f.app.usage.summary({
    runId: main.id,
  })).budget!.requests, 2);
  assert.equal((await f.app.activity.list({
    sessionId: childId,
  })).filter((row) => row.type === 'session.reporting').length, 1);
});

test('HTTP retries must acquire a fresh allowance instead of bypassing the coordinator budget', async (t) => {
  let calls = 0;
  const f = await appFixture(t, async () => {
    calls++;
    throw new ProviderFailure('MODEL_UNAVAILABLE', 'Fixture transport interrupted', {
      outcome: 'unknown',
    });
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 1 } },
  });
  const finished = await f.app.runs.wait({
    id: started.run!.id,
  });
  assert.equal(calls, 1);
  assert.match(finished!.error!, /shared model-attempt budget/);
  const records = await f.app.usage.list({
    runId: finished!.id,
  });
  assert.equal(records.length, 2);
  assert.equal(records[1].outcome, 'not-dispatched');
});

test('dollar admission stops before inference and a raised successor preserves saved work', async (t) => {
  let calls = 0;
  const f = await appFixture(t, async () => {
    calls++;
    return answer();
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxCostUsd: 0.000001 } },
  });
  const failed = (await f.app.runs.wait({
    id: started.run!.id,
  }))!;
  assert.equal(calls, 0);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /exceed the shared dollar budget/);
  assert.equal((await f.app.usage.list({
    runId: failed.id,
  }))[0].outcome, 'not-dispatched');
  await fs.writeFile(path.join(failed.workspace, 'saved.txt'), 'Preserved work');
  const continued = await f.app.runs.retry({
    id: failed.id,
    options: { budget: { maxCostUsd: 1 } },
  });
  const finished = (await f.app.runs.wait({
    id: continued.run!.id,
  }))!;
  assert.equal(finished.status, 'completed');
  assert.equal(calls, 1);
  assert.equal(finished.budgetRootId, failed.budgetRootId);
  assert.equal(await fs.readFile(path.join(finished.workspace, 'saved.txt'), 'utf8'), 'Preserved work');
  assert.equal((await f.app.usage.summary({
    runId: finished.id,
  })).budget!.requests, 1);
});

test('verification cannot cache a failed check hidden by a later successful shell statement', async (t) => {
  const f = await appFixture(t, async () => answer());
  const context = { sessionId: 'verification', workspace: f.source, signal: AbortSignal.timeout(10000) };
  const execute = () => f.app.tools.execute({
    name: 'verification_run',
    arguments: { command: 'false; printf should-not-run', reuse: true },
    context,
  });
  for (let index = 0; index < 2; index++) {
    const result = await execute();
    assert.equal(result.exitCode, 1);
    const wrapper = JSON.parse(result.content);
    assert.equal(wrapper.reused, false);
    assert.equal(JSON.parse(wrapper.output).stdout, '');
  }
  const listed = await f.app.tools.execute({
    name: 'verification_list',
    arguments: {},
    context,
  });
  assert.deepEqual(JSON.parse(listed.content), []);
});

test('automatic review shares admission and cannot report successful work after exhausting its budget', async (t) => {
  let calls = 0;
  const f = await appFixture(t, async () => {
    calls++;
    return answer();
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 2 }, review: { enabled: true, maxRounds: 1, participants: [{ name: 'Independent view', instructions: 'Review the files' }, { name: 'Another view', instructions: 'Check behavior' }] } },
  });
  const finished = await f.app.runs.wait({
    id: started.run!.id,
  });
  assert.equal(calls, 2);
  assert.equal(finished!.status, 'failed');
  assert.equal(finished!.review!.status, 'failed');
  assert.match(finished!.error!, /shared model-attempt budget/);
  assert.equal(finished!.review!.reports.length, 1, 'A denied report stops the review cycle without starting another reviewer.');
});

test('compaction preserves multiple completed actions and collaborator results across checkpoint reload', () => {
  const history: SessionMessage[] = [{ id: 'policy', role: 'system', content: 'Policy' }, { id: 'task', role: 'user', content: 'Finish the current task' }];
  const add = (id: string, name: string, args: unknown, result: string, effect: 'read' | 'write' | 'command') => history.push({
    id: id + '-call',
    role: 'assistant',
    content: '',
    toolCalls: [{ id, name, arguments: args }],
  }, {
    id: id + '-result',
    role: 'tool',
    toolName: name,
    toolCallId: id,
    content: result,
    observation: { effect, inputHash: id, resultHash: id, isError: false, exitCode: 0, tree: 'tree' },
  });
  add('write', 'write_file', {
    path: 'fixed.ts',
  }, '{"path":"fixed.ts","bytes":30}', 'write');
  add('check', 'verification_run', {
    command: 'npm test',
  }, '{"verification":"passed-check","output":"{\\"exitCode\\":0}"}', 'command');
  add('helper', 'session_wait', {
    sessionId: 'helper-id',
  }, '{"sessionId":"helper-id","status":"completed","result":"Implementation finished; no unresolved issues."}', 'read');
  for (let index = 0; index < 30; index++)
    add('read-' + index, 'read_file', {
      path: 'unrelated.log',
    }, 'x'.repeat(2000), 'read');
  const input = { id: 'view', revision: 'one', messages: history, contextTokens: 8192, outputTokens: 2048 };
  const projected = projectContext(input);
  const content = projected.messages.map((message) => message.content).join('\n');
  assert.match(content, /fixed\.ts/);
  assert.match(content, /passed-check/);
  assert.match(content, /helper-id/);
  assert.match(content, /completed/);
  const checkpoint = JSON.parse(JSON.stringify(projected.state));
  assert.deepEqual(projectContext({
    ...input,
    previous: checkpoint,
  }).messages, projected.messages);
  assert.equal(projected.messages.some((message) => 'observation' in message), false);
  assert.ok(Buffer.byteLength(JSON.stringify(projected.messages)) <= (8192 - 2048) * 4);
});

test('repeat feedback ignores independent reviewers, changed trees and genuinely new evidence', () => {
  const observation = { effect: 'read' as const, inputHash: 'read', resultHash: 'same', tree: 'tree', isError: false };
  const message = (id: string, changes = {}): SessionMessage => ({ id, role: 'tool', content: 'same', observation: { ...observation, ...changes } });
  const history: SessionMessage[] = [{ role: 'user', content: 'Inspect' }, message('one'), message('two')];
  assert.equal(repeatedObservation(history, observation), 3);
  assert.equal(repeatedObservation([], observation), 1, 'A fresh independent reviewer has its own evidence.');
  assert.equal(repeatedObservation(history, {
    ...observation,
    tree: 'edited',
  }), 1);
  assert.equal(repeatedObservation([...history, message('new', {
    resultHash: 'new evidence',
  })], observation), 1);
  assert.equal(repeatedObservation([...history, { role: 'user', content: 'New assignment' }], observation), 1);
  assert.equal(repeatedObservation(history, {
    ...observation,
    tree: undefined,
  }), 1);
  const messages = [{ id: 'policy', role: 'system', content: 'Policy' }, { id: 'task', role: 'user', content: 'Task' }, { ...message('repeat'), toolName: 'read_file', observation: { ...observation, repeats: 3 } }] as SessionMessage[];
  const projected = projectContext({
    id: 'view',
    revision: 'one',
    messages,
    contextTokens: 1024,
    outputTokens: 256,
  });
  assert.match(projected.messages.at(-1)!.content, /same invocation.*3 times/);
  assert.equal(projected.messages.some((message) => 'observation' in message), false);
});

test('shared workspace snapshots are invalidated by concurrent writers and external refresh', async () => {
  let tree = 'one';
  let captures = 0;
  const evidence = new WorkspaceEvidence(async () => {
    captures++;
    return tree;
  });
  assert.equal(await evidence.snapshot('workspace'), 'one');
  assert.equal(await evidence.snapshot('workspace'), 'one');
  assert.equal(captures, 1);
  const end = evidence.begin('workspace');
  assert.equal(await evidence.snapshot('workspace'), undefined);
  tree = 'two';
  end();
  assert.equal(await evidence.snapshot('workspace'), 'two');
  tree = 'external edit';
  assert.equal(await evidence.snapshot('workspace', true), 'external edit');
});

test('actual repeated reads warn in their own conversation and an edit clears the recurrence', async (t) => {
  const requests: ModelMessage[][] = [];
  let step = 0;
  const f = await appFixture(t, async (request) => {
    requests.push(request.messages);
    if (++step <= 3)
      return { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'read-' + step, name: 'observe', arguments: {} }] } };

    if (step === 4)
      return { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'edit', name: 'change', arguments: {} }] } };

    if (step === 5)
      return { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'read-edited', name: 'observe', arguments: {} }] } };

    return answer();
  });
  f.app.tools.register({
    effect: 'read',
    definition: { name: 'observe', description: 'Observe', parameters: {} },
    async execute({ context }) { return { content: await fs.readFile(path.join(context.workspace, 'code.txt'), 'utf8') }; },
  });
  f.app.tools.register({
    effect: 'write',
    definition: { name: 'change', description: 'Change', parameters: {} },
    async execute({ context }) {
      await fs.writeFile(path.join(context.workspace, 'code.txt'), 'changed');
      return { content: 'Changed' };
    },
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
  });
  const finished = await f.app.runs.wait({
    id: started.run!.id,
  });
  assert.equal(finished!.status, 'completed');
  assert.ok(requests[3].some((message) => message.content.includes('same invocation')));
  assert.equal(requests.at(-1)!.some((message) => message.content.includes('same invocation')), false);
});

for (const unavailable of [false, true])
  test(`budget planning evidence ${unavailable ? 'failure preserves an observed result' : 'reaches the next request without extra work-read calls'}`, async (t) => {
    const requests: ModelMessage[][] = [];
    const f = await appFixture(t, async (request) => {
      requests.push(request.messages);
      if (!request.messages.some((message) => message.role === 'tool'))
        return { ...answer(), finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'observe-budget', name: 'observe_budget_fixture', arguments: {} }] } };

      return answer();
    });
    if (unavailable)
      f.app.usage.summary = async () => { throw new Error('Fixture read failure'); };

    f.app.tools.register({
      effect: 'read',
      definition: { name: 'observe_budget_fixture', description: 'Observe fixture', parameters: {} },
      async execute() { return { content: 'Unchanged observation' }; },
    });
    const started = await f.app.runs.start({
      taskId: f.task.id,
      options: { budget: { maxRequests: 4 } },
    });
    const finished = await f.app.runs.wait({
      id: started.run!.id,
    });
    assert.equal(finished!.status, 'completed');
    assert.equal(requests.length, 2);
    if (unavailable)
      assert.equal(requests[1].at(-1)!.content, 'Unchanged observation');
    else
      assert.match(requests[1].at(-1)!.content, /"remainingRequests":3/);

    assert.equal(requests[0][0].content, requests[1][0].content);
    const history = await f.app.sessions.history({
      sessionId: finished!.sessionId,
    });
    const observed = history.messages.find((message) => message.role === 'tool')!;
    assert.equal(observed.content, 'Unchanged observation');
    assert.equal(observed.observation!.budget?.requests, unavailable ? undefined : 1);
  });
