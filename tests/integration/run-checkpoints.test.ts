import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../modules/application/create-application.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { collectCheckpoint } from '../../modules/runs/checkpoint.ts';

const done = (content = 'Done') => ({ model: 'fixture', finish: 'stop', message: { role: 'assistant', content } });
const call = (name, args = {}) => ({ model: 'fixture', finish: 'tools', message: { role: 'assistant', content: '', toolCalls: [{ id: 'call-' + name, name, arguments: args }] } });

const fixture = async (t, complete) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-run-checkpoints-'));
  const root = path.join(directory, 'source');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'result.txt'), 'Initial');
  await safeGit(['init', '-q'], {
    cwd: root,
  });
  await safeGit(['add', '.'], {
    cwd: root,
  });
  await safeGit(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial'], {
    cwd: root,
  });
  const transports = [{ id: 'fixture', create: ({ configuration }) => ({ id: configuration.id, revision: configuration.revision, complete }) }];
  const state = path.join(directory, 'state');
  const app = await createApplication({
    directory: state,
    transports,
  });
  t.after(async () => {
    await app.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  await app.modelConfigurations.save({
    configuration: { id: 'fixture', name: 'Fixture', model: 'fixture', transport: 'fixture' },
    default: true,
  });
  const project = await app.projects.connect({
    root,
  });
  const task = await app.tasks.create({
    projectId: project.project!.id,
    title: 'Preserve the change and check it',
    description: 'Change result.txt and verify the actual file.',
  });
  return { app, root, task, state, transports };
};

test('budget exhaustion persists observed files and checks without another physical model request, including after restart', async (t) => {
  let requests = 0;
  const f = await fixture(t, async () => {
    requests++;
    return call('save');
  });
  f.app.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Fixture', parameters: {} },
    async execute({ context }) {
      await fs.writeFile(path.join(context.workspace, 'result.txt'), 'Saved');
      return { content: 'Observed', command: { command: 'fixture-check', exitCode: 0, failed: false } };
    },
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 1 } },
  });
  const run = (await f.app.runs.wait({
    id: started.run!.id,
  }))!;
  assert.equal(run.status, 'failed');
  assert.equal(run.errorCode, 'WORK_BUDGET_EXHAUSTED');
  assert.equal(run.result, undefined);
  assert.equal(requests, 1);
  assert.deepEqual(run.checkpoint!.changes!.files.map((file) => file.path), ['result.txt']);
  assert.equal(run.checkpoint!.commands!.total, 1);
  assert.equal(run.checkpoint!.commands!.succeeded, 1);
  assert.equal(run.checkpoint!.unknownActions.total, 0);
  assert.equal(await fs.readFile(path.join(f.root, 'result.txt'), 'utf8'), 'Initial');
  await f.app.close();
  const restarted = await createApplication({
    directory: f.state,
    transports: f.transports,
  });
  t.after(() => restarted.close());
  assert.deepEqual((await restarted.runs.get({
    id: run.id,
  }))!.checkpoint, run.checkpoint);
  assert.equal(requests, 1);
});

test('retry projects a fresh checkpoint but keeps inherited exchanges readable only within the permitted work', async (t) => {
  const stale = '/old/sandbox/tmp/DO_NOT_REPLAY_DIAGNOSTICS';
  let firstSession;
  let resumedSession;
  let previousWorkspace;
  let requests = 0;
  let effects = 0;
  const f = await fixture(t, async (request) => {
    requests++;
    firstSession ??= request.sessionId;
    if (request.sessionId === firstSession)
      return call('save');

    if (!resumedSession) {
      resumedSession = request.sessionId;
      assert.equal(JSON.stringify(request.messages).includes(stale), false);
      assert.equal(JSON.stringify(request.messages).includes(previousWorkspace), false, 'Paths in saved agent notes are historical, not current execution roots.');
      assert.ok(request.messages.some((m) => m.content.includes('<previous-workspace>')));
      assert.ok(request.messages.some((m) => m.content.includes('Saved-work checkpoint')));
      assert.ok(request.messages.some((m) => m.content.includes('result.txt')));
      const header = request.messages[0].content;
      const boundary = /"savedHistoryBefore":(\d+)/.exec(header);
      assert.ok(boundary);
      return call('session_status', {
        history: true,
        before: Number(boundary[1]),
        limit: 100,
      });
    }

    assert.ok(request.messages.at(-1).content.includes(stale));
    return done('Continued from saved changes.');
  });
  f.app.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Fixture', parameters: {} },
    async execute({ context }) {
      effects++;
      await fs.writeFile(path.join(context.workspace, 'result.txt'), 'Saved');
      return { content: stale };
    },
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
    options: { budget: { maxRequests: 1 }, tools: ['save', 'session_status'] },
  });
  const first = (await f.app.runs.wait({
    id: started.run!.id,
  }))!;
  const oldHistory = await f.app.sessions.history({
    sessionId: first.sessionId,
    limit: 100,
  });
  previousWorkspace = first.workspace;
  await f.app.workState.update({
    sessionId: first.sessionId,
    expectedRevision: 0,
    summary: 'Saved changes in ' + first.workspace,
    openQuestions: [],
    evidence: [],
  });
  const denied = (await f.app.runs.retry({
    id: first.id,
  })).run!;
  assert.equal((await f.app.runs.wait({
    id: denied.id,
  }))!.errorCode, 'WORK_BUDGET_EXHAUSTED');
  assert.equal(requests, 1, 'A retry must not reset or silently increase the shared budget.');
  const startedAgain = await f.app.runs.retry({
    id: first.id,
    options: { budget: { maxRequests: 3 } },
  });
  const second = (await f.app.runs.wait({
    id: startedAgain.run!.id,
  }))!;
  assert.equal(second.status, 'completed');
  assert.equal(effects, 1);
  assert.equal(requests, 3);
  assert.equal(await fs.readFile(path.join(second.workspace, 'result.txt'), 'utf8'), 'Saved');
  assert.deepEqual((await f.app.sessions.history({
    sessionId: first.sessionId,
    limit: 100,
  })).messages, oldHistory.messages);
  const own = await f.app.sessions.get({
    id: second.sessionId,
  });
  assert.ok(own!.resume!.historyEnd > 1);
  assert.deepEqual(second.options?.tools, ['save', 'session_status']);
  const unrelated = await f.app.sessions.create();
  const forbidden = await f.app.tools.execute({
    name: 'session_status',
    arguments: { sessionId: second.sessionId, history: true },
    context: { sessionId: unrelated.sessionId, workspace: f.root, signal: AbortSignal.timeout(5000) },
  });
  assert.equal(forbidden.isError, true);
});

test('cancellation preserves a performed change and marks the interrupted tool outcome unconfirmed', async (t) => {
  const entered = Promise.withResolvers<void>();
  let effects = 0;
  const f = await fixture(t, async () => call('external-action'));
  f.app.tools.register({
    effect: 'command',
    definition: { name: 'external-action', description: 'Fixture', parameters: {} },
    async execute({ context }) {
      effects++;
      await fs.writeFile(path.join(context.workspace, 'result.txt'), 'Already performed');
      entered.resolve();
      await new Promise<void>((_, reject) => {
        context.signal.addEventListener('abort', () => reject(new Error('Stopped after the side effect')), {
          once: true,
        });
      });
      return { content: 'Unreachable' };
    },
  });
  const started = await f.app.runs.start({
    taskId: f.task.id,
  });
  await entered.promise;
  f.app.runs.cancel({
    id: started.run!.id,
  });
  const run = (await f.app.runs.wait({
    id: started.run!.id,
  }))!;
  assert.equal(run.status, 'interrupted');
  assert.equal(run.checkpoint!.unknownActions.total, 1);
  assert.equal(run.checkpoint!.unknownActions.items[0].tool, 'external-action');
  assert.deepEqual(run.checkpoint!.changes!.files.map((file) => file.path), ['result.txt']);
  assert.equal(effects, 1);
});

test('observation-port failures are explicit unknowns rather than invented empty or successful observations', async () => {
  const checkpoint = await collectCheckpoint({
    run: { id: 'run', sessionId: 'session', workspace: '.', base: 'HEAD' },
    inspectChanges() { throw new Error('Git unavailable'); },
    activity: { list() { throw new Error('Log unavailable'); } },
    sessions: { async history() { return { messages: [], start: 0, total: 0 }; } },
  });
  assert.equal(checkpoint.changes, undefined);
  assert.equal(checkpoint.commands, undefined);
  assert.equal(checkpoint.limitations.length, 2);
});
