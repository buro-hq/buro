import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkState, WorkStateUpdate } from '#shared/contracts';
import type { Session, SessionMessage } from '../../modules/sessions/session.ts';
import type { Run } from '../../modules/runs/run.ts';
import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { EventBus } from '../../modules/events/event-bus.ts';
import { WorkStateService, workStateTools } from '../../modules/work-state/index.ts';
import { ToolRegistry } from '../../modules/tools/tool-registry.ts';
import { createApplication } from '../../modules/application/create-application.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { apiMethods } from '../../modules/api/dispatch.ts';
import { projectContext } from '../../modules/sessions/context.ts';

const note = (sessionId: string): WorkStateUpdate => ({
  sessionId,
  expectedRevision: 0,
  summary: 'Admission race fixed; the pending check is still unresolved.',
  openQuestions: ['Does replacement preserve capacity during an active request?'],
  evidence: ['Changed modules/models/transports.ts', 'verification:previous-check'],
  nextCheck: { reason: 'Resolve concurrent replacement behavior before declaring this fixed.', command: 'node --test tests/integration/transport-lifecycle.test.ts' },
});
const fixture = (t: { after(callback: () => Promise<void>): void }) => {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  t.after(() => storage.close());
  const sessions = new Map<string, Session>();
  const runs = new Map<string, Run>();
  const input = {
    store: storage.records<WorkState>('work-state', {
      indexes: [['workId']],
    }),
    sessions: { get: async ({ id }: { id: string }) => sessions.get(id) },
    runs: { get: async ({ id }: { id: string }) => runs.get(id) },
    events: new EventBus(),
  };
  const add = (id: string, parentId?: string, runId?: string) => sessions.set(id, {
    id,
    parentId,
    runId,
    modelId: 'fixture',
    instructions: '',
    messageCount: 0,
    status: 'idle',
    createdAt: 'now',
    updatedAt: 'now',
  });
  return { service: new WorkStateService(input), input, sessions, runs, add };
};

test('checkpoints survive restart, isolate unrelated work and remain available to linked attempts', async (t) => {
  const f = fixture(t);
  f.add('coordinator', undefined, 'first');
  f.add('helper', 'coordinator', 'first');
  f.add('successor', undefined, 'second');
  f.add('unrelated', undefined, 'other');
  for (const id of ['first', 'second', 'other'])
    f.runs.set(id, {
      id,
      budgetRootId: id === 'second' ? 'first' : id,
      taskId: 'task',
      projectId: 'project',
      sessionId: id,
      workspace: '.',
      base: 'HEAD',
      status: 'idle',
      createdAt: 'now',
    });
  assert.equal((await f.service.update(note('coordinator'))).ok, true);
  assert.equal((await f.service.update({
    ...note('helper'),
    summary: 'Helper checked cancellation.',
  })).ok, true);
  const restarted = new WorkStateService(f.input);
  const page = await restarted.read({
    sessionId: 'successor',
  });
  assert.equal(page.ok, true);
  assert.equal(page.own, undefined);
  assert.deepEqual(new Set(page.states.map((state) => state.id)), new Set(['coordinator', 'helper']));
  assert.equal((await restarted.read({
    sessionId: 'unrelated',
  })).states.length, 0);
  assert.equal((await restarted.read({
    sessionId: 'missing',
  })).ok, false);
  const changed = await restarted.update({
    ...note('coordinator'),
    expectedRevision: 1,
    openQuestions: [],
    nextCheck: undefined,
  });
  assert.equal(changed.state!.revision, 2);
  assert.equal(changed.state!.nextCheck, undefined);
  assert.equal((await restarted.read({
    sessionId: 'helper',
  })).own!.summary, 'Helper checked cancellation.');
});

test('stale concurrent checkpoint updates return a conflict and preserve the winner', async (t) => {
  const f = fixture(t);
  f.add('one');
  f.add('child', 'one');
  f.add('other');
  const results = await Promise.all([
    f.service.update(note('one')),
    f.service.update({
      ...note('one'),
      summary: 'A competing update',
    }),
  ]);
  assert.deepEqual(results.map((result) => result.ok), [true, false]);
  assert.equal(results[1].state!.summary, results[0].state!.summary);
  assert.equal((await f.service.read({
    sessionId: 'child',
  })).states[0].id, 'one');
  assert.equal((await f.service.read({
    sessionId: 'other',
  })).states.length, 0);
});

test('read-only checkpoints validate model input, bind ownership to the caller and paginate all collaborators', async (t) => {
  const f = fixture(t);
  f.add('root');
  const tools = new ToolRegistry();
  for (const tool of workStateTools(f.service))
    tools.register(tool);
  const context = { sessionId: 'root', workspace: '.', readOnly: true, signal: AbortSignal.timeout(5000) };
  const { sessionId: _sessionId, ...argumentsValue } = note('root');
  for (const invalid of [
    { ...argumentsValue, sessionId: 'another' },
    { ...argumentsValue, nextCheck: { reason: '' } },
    { ...argumentsValue, expectedRevision: -1 },
    { ...argumentsValue, summary: 'x'.repeat(2001) },
  ])
    assert.equal((await tools.execute({
      name: 'work_update',
      arguments: invalid,
      context,
    })).isError, true);
  assert.equal((await f.service.read({
    sessionId: 'root',
  })).own, undefined);
  assert.equal((await tools.execute({
    name: 'work_update',
    arguments: argumentsValue,
    context,
  })).isError, false);
  assert.equal(tools.definitions({
    readOnly: true,
  }).length, 2);
  for (let index = 0; index < 24; index++) {
    const id = 'child-' + index;
    f.add(id, 'root');
    await f.service.update(note(id));
  }
  const first = await f.service.read({
    sessionId: 'root',
  });
  const second = await f.service.read({
    sessionId: 'root',
    offset: first.nextOffset,
  });
  assert.equal(first.states.length, 20);
  assert.equal(second.states.length, 5);
  assert.equal(new Set([...first.states, ...second.states].map((state) => state.id)).size, 25);
  assert.equal(first.own!.id, 'root');
});

test('application tools and API recover explicit questions after context compaction and reload', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-work-state-'));
  const app = await createApplication({
    directory,
    transports: [{ id: 'fixture', create: ({ configuration }) => new ModelBackend({
      provider: { id: configuration.id, revision: configuration.revision, local: true, complete: async () => { throw new Error('No inference is needed'); } },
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
    configuration: { id: 'fixture', name: 'Fixture', transport: 'fixture', model: 'fixture' },
  });
  const session = await app.sessions.create();
  const { sessionId: _sessionId, ...args } = note(session.sessionId);
  const result = await app.tools.execute({
    name: 'work_update',
    arguments: args,
    context: { sessionId: session.sessionId, workspace: directory, signal: AbortSignal.timeout(5000) },
  });
  assert.equal(result.isError, false);
  const page = await apiMethods(app)['work-state.read']({
    sessionId: session.sessionId,
  });
  assert.deepEqual(page.own!.openQuestions, args.openQuestions);
  const messages: SessionMessage[] = [
    { id: 'system', role: 'system', content: 'Continue the current assignment.' },
    { id: 'user', role: 'user', content: 'Fix the concurrency issue.' },
    { id: 'save', role: 'assistant', content: '', toolCalls: [{ id: 'note', name: 'work_update', arguments: args }] },
    { id: 'saved', role: 'tool', toolCallId: 'note', toolName: 'work_update', content: result.content },
    ...Array.from({
      length: 20,
    }, (_, index): SessionMessage => ({ id: 'old-' + index, role: 'assistant', content: 'Earlier investigation. '.repeat(100) })),
    { id: 'latest', role: 'assistant', content: 'Continue from the saved checkpoint.' },
  ];
  const input = { id: 'context', revision: 'one', contextTokens: 8192, outputTokens: 1024, messages };
  const projected = projectContext(input);
  assert.equal(projected.compacted, true);
  const text = JSON.stringify(projected.messages);
  assert.match(text, /Resolve concurrent replacement behavior/);
  assert.match(text, /Does replacement preserve capacity/);
  assert.match(text, /verification:previous-check/);
  const reloaded = projectContext({
    ...input,
    previous: JSON.parse(JSON.stringify(projected.state)),
  });
  assert.deepEqual(reloaded.messages, projected.messages);
});
