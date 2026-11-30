import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ModelCompletion, ModelProvider } from '../../agent/contracts/model.ts';
import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { JsonStorage } from '../../modules/storage/json-storage.ts';
import { EventBus } from '../../modules/events/bus.ts';

import type { Notification } from '#shared/contracts';
import { ModelRegistry } from '../../modules/models/registry.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { ToolRegistry } from '../../modules/tools/registry.ts';
import { ActivityLog } from '../../modules/sessions/activity-log.ts';
import { SessionService } from '../../modules/sessions/service.ts';
import { ConversationStore } from '../../modules/sessions/store.ts';
import { receiptTools, type ToolReceipt } from '../../modules/sessions/receipts.ts';
import { TaskService } from '../../modules/tasks/service.ts';
import { ProjectService } from '../../modules/projects/service.ts';
import { RunService } from '../../modules/runs/service.ts';
import { GitWorkspaces } from '../../modules/workspaces/git-workspaces.ts';
import { GitChanges } from '../../modules/results/git-changes.ts';
import { conversationContext } from '../../modules/sessions/context.ts';
import { AgentService } from '../../modules/agents/service.ts';
import { sessionTools } from '../../modules/agents/session-tools.ts';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';
import { fileTools } from '../../modules/files/file-tools.ts';
import { SettingsService } from '../../modules/settings/service.ts';
import { MaterialService } from '../../modules/materials/service.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

function reply(content: string, finish: ModelCompletion['finish'] = 'stop'): ModelCompletion {
  return { model: 'test-model', finish, message: { role: 'assistant', content } };
}

function tool(name: string, argumentsValue: unknown = {}): ModelCompletion {
  return {
    ...reply('', 'tools'),
    message: {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call-' + name, name, arguments: argumentsValue }],
    },
  };
}

function fixture(t: { after(callback: () => Promise<void>): void }) {
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  const observations: Notification[] = [];
  const events = new EventBus();
  events.subscribe((event) => {
    observations.push(event);
  });
  const models = new ModelRegistry({
    adapterState: storage.records('adapter-state'),
  });
  const tools = new ToolRegistry();
  const activity = new ActivityLog({
    store: storage.records('activity'),
  });
  const conversations = new ConversationStore({
    storage,
  });
  const receipts = storage.records<ToolReceipt>('receipts', {
    indexes: [['sessionId']],
  });
  for (const entry of receiptTools({
    store: receipts,
  }))
    tools.register(entry);
  const sessions = new SessionService({
    store: conversations,
    models,
    tools,
    activity,
    events,
    receipts,
  });
  t.after(() => storage.close());
  function model(id: string, complete: ModelProvider['complete']) {
    models.register({
      id,
      name: id,
      model: id,
      contextTokens: 32768,
      outputTokens: 8192,
      backend: new ModelBackend({
        provider: { id, revision: id + '-v1', local: true, complete },
      }),
    });
  }
  return { storage, conversations, receipts, models, tools, activity, sessions, observations, model, events };
}

for (const backend of ['sqlite', 'json']) {
  test(`${backend}: feature state persists independently of notifications and returned objects`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-modules-'));
    const open = () =>
      backend === 'sqlite'
        ? new SqliteStorage({
            filename: path.join(directory, 'state.sqlite'),
          })
        : new JsonStorage({
            directory,
          });
    let storage = open();
    t.after(async () => {
      await storage.close();
      await fs.rm(directory, {
        recursive: true,
        force: true,
      });
    });
    const events = new EventBus();
    events.subscribe(() => {
      throw new Error('An observer cannot undo persisted work');
    });
    const tasks = new TaskService({
      store: storage.records('tasks'),
      events,
    });
    const created = await tasks.create({
      projectId: 'project',
      title: 'Original',
      description: 'Intent',
    });
    created.title = 'Changed by caller';
    assert.equal((await tasks.get({
      id: created.id,
    }))!.title, 'Original');
    await storage.close();
    storage = open();
    const reopened = new TaskService({
      store: storage.records('tasks'),
      events: new EventBus(),
    });
    assert.equal((await reopened.get({
      id: created.id,
    }))!.title, 'Original');
    assert.equal((await storage.records('sessions').list()).length, 0);
    assert.equal(
      await reopened.update({
        id: 'missing',
        projectId: 'project',
        title: 'Missing',
        description: '',
      }),
      undefined,
    );
  });
}

test('any session can use tools and return a result without a role, workflow grammar, reviewer or mandatory checks', async (t) => {
  const f = fixture(t);
  let writes = 0;
  let requests = 0;
  f.tools.register({
    effect: 'write',
    definition: {
      name: 'save',
      description: 'Save the requested result',
      parameters: { type: 'object' },
    },
    async execute() {
      writes++;
      return { content: 'Saved' };
    },
  });
  f.model('local', async (input) => {
    requests++;
    assert.equal(input.schema, undefined);
    if (requests === 1)
      return tool('save');

    assert.equal(input.messages.at(-1)!.content, 'Saved');
    return reply('Done');
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Complete the task',
    workspace: '/tmp',
  });
  assert.equal(result.text, 'Done');
  assert.equal(writes, 1);
  assert.equal((await f.sessions.get({
    id: created.sessionId,
  }))!.status, 'completed');
});

test('output truncation continues inside the model/tool loop and never executes an incomplete proposal', async (t) => {
  const f = fixture(t);
  let requests = 0;
  let writes = 0;
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: { type: 'object' } },
    async execute() {
      writes++;
      return { content: 'Saved once' };
    },
  });
  f.model('local', async (input) => {
    requests++;
    if (requests === 1)
      return { ...tool('save'), finish: 'length' };

    if (requests === 2) {
      assert.ok(
        input.messages.some(
          (message) => message.role === 'tool' && message.content.includes('not executed'),
        ),
      );
      return tool('save');
    }

    return reply('Done');
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Save it',
    workspace: '/tmp',
  });
  assert.equal(result.ok, true);
  assert.equal(writes, 1);
  assert.equal(requests, 3);
});

test('model changes keep the same history while private adapter state stays with its model and outside notifications', async (t) => {
  const f = fixture(t);
  const privateA = 'private-test-continuation-A';
  const privateB = 'private-test-continuation-B';
  let firstRequests = 0;
  f.tools.register({
    effect: 'read',
    definition: {
      name: 'switch',
      description: 'Select another model',
      parameters: { type: 'object' },
    },
    async execute(input) {
      const modelId = (input.arguments as { modelId: string }).modelId;
      assert.equal(
        await f.sessions.switchModel({
          sessionId: input.context.sessionId,
          modelId,
        }),
        true,
      );
      return { content: 'Selected ' + modelId };
    },
  });
  f.model('first', async (input) => {
    firstRequests++;
    if (firstRequests === 1) {
      const response = tool('switch', {
        modelId: 'second',
      });
      response.message.continuation = { value: privateA };
      return response;
    }

    assert.ok(JSON.stringify(input.messages).includes(privateA));
    assert.ok(!JSON.stringify(input.messages).includes(privateB));
    return reply('Finished with shared history');
  });
  f.model('second', async (input) => {
    assert.ok(input.messages.some((message) => message.content === 'Selected second'));
    assert.ok(!JSON.stringify(input.messages).includes(privateA));
    const response = tool('switch', {
      modelId: 'first',
    });
    response.message.continuation = { value: privateB };
    return response;
  });
  const created = await f.sessions.create({
    modelId: 'first',
  });
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Use both models',
    workspace: '/tmp',
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.sessionId, created.sessionId);
  assert.equal((await f.sessions.list()).length, 1);
  assert.ok(!JSON.stringify(f.observations).includes('private-test-continuation'));
  assert.ok(
    !JSON.stringify(await f.sessions.get({
      id: created.sessionId,
    })).includes(
      'private-test-continuation',
    ),
  );
});

test('a second writer cannot enter a session while independent sessions remain runnable', async (t) => {
  const f = fixture(t);
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  const waiting = new Promise<void>((resolve) => (release = resolve));
  let requests = 0;
  f.model('local', async () => {
    requests++;
    started();
    await waiting;
    return reply('Done');
  });
  const first = await f.sessions.create();
  const second = await f.sessions.create();
  const active = f.sessions.run({
    sessionId: first.sessionId,
    input: 'First',
    workspace: '/tmp',
  });
  const duplicate = await f.sessions.run({
    sessionId: first.sessionId,
    input: 'Duplicate',
    workspace: '/tmp',
  });
  assert.equal(duplicate.ok, false);
  await entered;
  const independent = f.sessions.run({
    sessionId: second.sessionId,
    input: 'Second',
    workspace: '/tmp',
  });
  release();
  assert.ok((await active).ok);
  assert.ok((await independent).ok);
  assert.equal(requests, 2);
});

async function projectFixture(t: { after(callback: () => Promise<void>): void }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-run-modules-'));
  const root = path.join(directory, 'source');
  await fs.mkdir(root);
  await exec('git', ['init', '-q', root]);
  await exec('git', ['config', 'user.name', 'Buro test'], {
    cwd: root,
  });
  await exec('git', ['config', 'user.email', 'test@example.invalid'], {
    cwd: root,
  });
  await fs.writeFile(path.join(root, 'result.txt'), 'original');
  await exec('git', ['add', '.'], {
    cwd: root,
  });
  await exec('git', ['commit', '-qm', 'Initial'], {
    cwd: root,
  });
  const f = fixture({
    after() {},
  });
  const projects = new ProjectService({
    store: f.storage.records('projects'),
    events: f.events,
  });
  const tasks = new TaskService({
    store: f.storage.records('tasks'),
    events: f.events,
  });
  const settings = new SettingsService({
    store: f.storage.records('settings'),
    events: f.events,
  });
  const materials = new MaterialService({
    store: f.storage.records('materials'),
    events: f.events,
  });
  const runs = new RunService({
    store: f.storage.records('runs'),
    projects,
    tasks,
    sessions: f.sessions,
    workspaces: new GitWorkspaces({
      directory: path.join(directory, 'workspaces'),
    }),
    settings,
    materials,
    activity: f.activity,
    events: f.events,
  });
  t.after(async () => {
    await runs.close();
    await f.storage.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  const project = (await projects.connect({
    root,
  })).project!;
  const task = await tasks.create({
    projectId: project.id,
    title: 'Write the result',
    description: 'Keep the source intact.',
  });
  return { ...f, root, directory, projects, tasks, runs, task };
}

test('parallel runs of one task have independent files and linked sessions; completion needs no review gate', async (t) => {
  const f = await projectFixture(t);
  let waiting = 0;
  let release!: () => void;
  const bothEntered = new Promise<void>((resolve) => (release = resolve));
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: {} },
    async execute({ context }) {
      await fs.writeFile(path.join(context.workspace, 'result.txt'), context.runId!);
      if (++waiting === 2)
        release();

      await bothEntered;
      return { content: context.runId! };
    },
  });
  f.model('local', async ({ messages }) =>
    messages.at(-1)?.role === 'tool' ? reply('Done') : tool('save'));
  const starts = await Promise.all([
    f.runs.start({
      taskId: f.task.id,
    }),
    f.runs.start({
      taskId: f.task.id,
    }),
  ]);
  assert.ok(starts.every((start) => start.ok));
  const [first, second] = starts.map((start) => start.run!);
  const finished = await Promise.all(starts.map((start) => f.runs.wait({
    id: start.run!.id,
  })));
  assert.ok(finished.every((run) => run?.status === 'completed'));
  assert.notEqual(first.workspace, second.workspace);
  assert.equal(await fs.readFile(path.join(first.workspace, 'result.txt'), 'utf8'), first.id);
  assert.equal(await fs.readFile(path.join(second.workspace, 'result.txt'), 'utf8'), second.id);
  assert.equal(await fs.readFile(path.join(f.root, 'result.txt'), 'utf8'), 'original');
  assert.equal((await f.sessions.get({
    id: first.sessionId,
  }))!.runId, first.id);
  assert.notEqual(first.sessionId, second.sessionId);
});

test('retry carries saved files and history into a new attempt and preserves explicit access options', async (t) => {
  const f = await projectFixture(t);
  let requests = 0;
  f.model('local', async (input) => {
    requests++;
    if (requests === 1)
      return reply('First attempt result');

    assert.ok(input.messages.some((message) => message.content.includes('First attempt result')));
    assert.ok(input.messages.at(-1)!.content.includes('new attempt'));
    return reply('Continued result');
  });
  const first = (await f.runs.start({
    taskId: f.task.id,
    options: { readOnly: true, tools: [] },
  }))
    .run!;
  await f.runs.wait({
    id: first.id,
  });
  await fs.writeFile(path.join(first.workspace, 'result.txt'), 'preserved edit');
  await fs.writeFile(path.join(first.workspace, 'new.txt'), 'preserved untracked file');
  const retry = (await f.runs.retry({
    id: first.id,
  })).run!;
  assert.notEqual(retry.id, first.id);
  assert.notEqual(retry.sessionId, first.sessionId);
  assert.notEqual(retry.workspace, first.workspace);
  assert.equal(retry.previousRunId, first.id);
  assert.deepEqual(retry.options, {
    readOnly: true,
    tools: [],
  });
  assert.equal(
    await fs.readFile(path.join(retry.workspace, 'result.txt'), 'utf8'),
    'preserved edit',
  );
  assert.equal(
    await fs.readFile(path.join(retry.workspace, 'new.txt'), 'utf8'),
    'preserved untracked file',
  );
  assert.equal((await f.runs.wait({
    id: retry.id,
  }))!.status, 'completed');
  assert.equal((await f.sessions.get({
    id: retry.sessionId,
  }))!.parentId, undefined);
});

test('recovery marks an abandoned run interrupted and a new attempt does not replay an unknown tool outcome', async (t) => {
  const f = await projectFixture(t);
  f.model('local', async () => reply('Initial'));
  const previous = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  await f.runs.wait({
    id: previous.id,
  });
  const session = (await f.conversations.load(previous.sessionId))!;
  await f.conversations.replace({
    ...session,
    status: 'running',
    messages: [...session.messages, tool('external-action').message],
  });
  await f.storage.records('runs').save({
    ...previous,
    status: 'running',
  });
  let actions = 0;
  f.tools.register({
    effect: 'command',
    definition: { name: 'external-action', description: 'Action', parameters: {} },
    async execute() {
      actions++;
      return { content: 'Executed' };
    },
  });
  f.model('local', async (input) => {
    assert.equal(input.messages.some((message) => message.role === 'tool'), false, 'A repaired inherited result must not leak into the active request without its hidden tool call.');
    assert.ok(
      input.messages.some(
        (message) => message.content.includes('unknownActions') && message.content.includes('external-action'),
      ),
    );
    return reply('Inspected saved state');
  });
  await f.runs.recover();
  assert.equal((await f.runs.get({
    id: previous.id,
  }))!.status, 'interrupted');
  const next = (await f.runs.retry({
    id: previous.id,
  })).run!;
  assert.equal((await f.runs.wait({
    id: next.id,
  }))!.status, 'completed');
  assert.equal(actions, 0);
});

test('oversized tool output cannot evict the current request and context projection does not change saved history', () => {
  const messages = [
    { role: 'system' as const, content: 'Instructions' },
    { role: 'user' as const, content: 'Original task' },
    {
      role: 'assistant' as const,
      content: '',
      toolCalls: [{ id: 'read', name: 'read', arguments: {} }],
    },
    { role: 'tool' as const, toolCallId: 'read', content: 'x'.repeat(100000) },
    { role: 'user' as const, content: 'Current task: fix the saved file' },
  ];
  const context = conversationContext({
    messages,
    contextTokens: 1024,
    outputTokens: 256,
  });
  assert.ok(context.some((message) => message.content.includes('Current task')));
  assert.ok(context.some((message) => message.role === 'tool' && message.toolCallId === 'read'));
  assert.ok(JSON.stringify(context).length < (1024 - 256) * 4);
  assert.equal(messages[3].content.length, 100000);
});

test('context projection reserves output and overhead using UTF-8 bytes without splitting tool exchanges', () => {
  const messages = [
    { role: 'system' as const, content: 'Instructions' },
    { role: 'user' as const, content: 'Inspect the saved log' },
    {
      role: 'assistant' as const,
      content: '',
      toolCalls: [{ id: 'read', name: 'read', arguments: {} }],
    },
    { role: 'tool' as const, toolCallId: 'read', content: '界'.repeat(500) },
  ];
  const before = structuredClone(messages);
  const context = conversationContext({
    messages,
    contextTokens: 2200,
    outputTokens: 1000,
    overheadTokens: 128,
    tokensPerByte: 1,
  });

  assert.ok(Buffer.byteLength(JSON.stringify(context), 'utf8') + 128 <= 1200);
  assert.ok(context.some((message) => message.role === 'assistant' && message.toolCalls?.[0].id === 'read'));
  assert.ok(context.some((message) => message.role === 'tool' && message.toolCallId === 'read'));
  assert.deepEqual(messages, before);
});

test('reported prompt usage calibrates later requests while preserving complete logs and private continuation', async (t) => {
  const f = fixture(t);
  const log = 'x'.repeat(70000);
  const thinking = '界'.repeat(1000);
  const schema = {
    type: 'object',
    properties: { value: { type: 'string', description: 'schema '.repeat(500) } },
  };
  let calls = 0;
  let reads = 0;

  f.tools.register({
    effect: 'read',
    definition: { name: 'read-log', description: 'log '.repeat(1500), parameters: {} },
    async execute() {
      reads++;
      return { content: log };
    },
  });
  f.model('dense', async (input) => {
    calls++;
    const inputTokens = Buffer.byteLength(JSON.stringify(input.messages), 'utf8') +
      Buffer.byteLength(JSON.stringify({
        tools: input.tools,
        schema: input.schema,
      }), 'utf8');

    assert.ok(inputTokens + input.maxOutputTokens <= input.contextTokens, 'The next request must leave its output allowance available');

    if (calls === 1) {
      const response = tool('read-log');
      response.message.continuation = { thinking };
      return { ...response, usage: { inputTokens, outputTokens: 1 } };
    }

    const assistant = input.messages.find((message) => message.role === 'assistant');
    const result = input.messages.find((message) => message.role === 'tool');

    assert.deepEqual(assistant?.continuation, {
      thinking,
    });
    assert.equal(result?.toolCallId, 'call-read-log');
    assert.notEqual(result?.content, log);
    return { ...reply('{"value":"done"}'), usage: { inputTokens, outputTokens: 1 } };
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Inspect the log without repeating the action',
    workspace: '/tmp',
    schema,
    maxRequests: 3,
  });
  const saved = await f.conversations.load(created.sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  assert.equal(reads, 1);
  const toolContent = saved?.messages.find((message) => message.role === 'tool')?.content;
  const receiptId = JSON.parse(toolContent!).receipt;
  assert.equal((await f.receipts.get(receiptId))?.content, log);
});

test('native aggregate usage is not treated as the size of one input prompt', async (t) => {
  const f = fixture(t);
  let calls = 0;

  f.tools.register({
    effect: 'read',
    definition: { name: 'read-log', description: 'Read', parameters: {} },
    async execute() {
      return { content: 'Observed result' };
    },
  });
  f.models.register({
    id: 'native',
    name: 'Native agent',
    model: 'native',
    contextTokens: 32768,
    outputTokens: 8192,
    backend: {
      id: 'agent',
      revision: 'v1',
      async complete() {
        calls++;
        return {
          ...(calls === 1 ? tool('read-log') : reply('Done')),
          usage: { inputTokens: 900000, outputTokens: 1 },
        };
      },
    },
  });
  const session = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: session.sessionId,
    input: 'Inspect saved state',
    workspace: '/tmp',
    maxRequests: 3,
  });

  assert.equal(result.ok, true);
  assert.equal(calls, 2);
});

test('ambiguous tool IDs are a response failure, never authority to perform actions', async (t) => {
  const f = fixture(t);
  let writes = 0;
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: {} },
    async execute() {
      writes++;
      return { content: 'Saved' };
    },
  });
  f.model('local', async () => {
    const response = tool('save');
    response.message.toolCalls!.push(response.message.toolCalls![0]);
    return response;
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Save',
    workspace: '/tmp',
  });
  assert.equal(result.ok, false);
  assert.equal(writes, 0);
});

test('cancelling a newly announced run takes effect before its first model request', async (t) => {
  const f = await projectFixture(t);
  let requests = 0;
  f.model('local', async () => {
    requests++;
    return reply('Must not run');
  });
  f.events.subscribe((notification) => {
    if (
      notification.type === 'run.updated' &&
      (notification.data as { status: string }).status === 'running'
    )
      f.runs.cancel({
        id: (notification.data as { id: string }).id,
      });
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  assert.equal((await f.runs.wait({
    id: started.id,
  }))!.status, 'interrupted');
  assert.equal(requests, 0);
});

test('closing the run owner joins startup before storage can close and does not start inference afterward', async (t) => {
  const f = await projectFixture(t);
  let requests = 0;
  f.model('local', async () => {
    requests++;
    return reply('Must not start');
  });
  const starting = f.runs.start({
    taskId: f.task.id,
  });
  await f.runs.close();
  assert.equal((await starting).ok, false);
  assert.equal(requests, 0);
  assert.equal((await f.runs.start({
    taskId: f.task.id,
  })).ok, false);
});

test('a saved attempt can continue after its editable task is removed', async (t) => {
  const f = await projectFixture(t);
  f.model('local', async () => reply('Done'));
  const first = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  await f.runs.wait({
    id: first.id,
  });
  await f.tasks.delete({
    id: f.task.id,
  });
  const retried = await f.runs.retry({
    id: first.id,
  });
  assert.equal(retried.ok, true, retried.error);
  assert.equal(retried.run?.title, f.task.title);
  assert.equal(retried.run?.description, f.task.description);
  assert.equal((await f.runs.wait({
    id: retried.run!.id,
  }))?.status, 'completed');
});

test('retry keeps the last selected model and original baseline unless the caller explicitly replaces them', async (t) => {
  const f = await projectFixture(t);
  f.model('initial', async () => reply('Initial result'));
  f.model('selected', async () => reply('Selected model result'));
  const first = (
    await f.runs.start({
      taskId: f.task.id,
      options: { modelId: 'initial', base: 'HEAD' },
    })
  ).run!;
  await f.runs.wait({
    id: first.id,
  });
  await f.sessions.switchModel({
    sessionId: first.sessionId,
    modelId: 'selected',
  });
  await fs.writeFile(path.join(f.root, 'later.txt'), 'Later source work');
  await exec('git', ['add', 'later.txt'], {
    cwd: f.root,
  });
  await exec(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'Later source work',
    ],
    {
      cwd: f.root,
    },
  );
  const next = (await f.runs.retry({
    id: first.id,
  })).run!;
  assert.equal(next.base, first.base);
  assert.equal((await f.runs.wait({
    id: next.id,
  }))!.result, 'Selected model result');
  await assert.rejects(fs.stat(path.join(next.workspace, 'later.txt')), {
    code: 'ENOENT',
  });
});

test('a collaborator can use another model, return feedback and retain explicit read-only access on follow-up', async (t) => {
  const f = await projectFixture(t);
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);
  let writes = 0;
  let childRequests = 0;
  let rootRequests = 0;
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: {} },
    async execute() {
      writes++;
      return { content: 'Saved' };
    },
  });
  f.model('root', async (input) => {
    rootRequests++;
    if (rootRequests === 1)
      return tool('session_start', {
        input: 'Inspect it',
        modelId: 'helper',
        readOnly: true,
      });

    const last = JSON.parse(input.messages.at(-1)!.content);
    if (rootRequests === 2)
      return tool('session_wait', {
        sessionId: last.sessionId,
      });

    if (rootRequests === 3) {
      assert.equal(last.result, 'Read-only feedback');
      return tool('session_send', {
        sessionId: last.sessionId,
        input: 'Check once more',
      });
    }

    assert.equal(last.text, 'Read-only feedback');
    return reply('Done with feedback');
  });
  f.model('helper', async (input) => {
    childRequests++;
    assert.ok(input.messages[0].content.includes(f.task.title));
    assert.ok(input.messages[0].content.includes(f.task.description));
    assert.ok(!input.tools.some((definition) => definition.name === 'save'));
    if (childRequests === 1 || childRequests === 3)
      return tool('save');

    assert.ok(input.messages.at(-1)!.content.includes('read-only'));
    return reply('Read-only feedback');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  const finished = (await f.runs.wait({
    id: started.id,
  }))!;
  assert.equal(finished.result, 'Done with feedback');
  assert.equal(writes, 0);
  const conversations = await f.sessions.list({
    runId: started.id,
  });
  assert.equal(conversations.length, 2);
  assert.equal(conversations.find((session) => session.parentId)?.modelId, 'helper');
});

test('a run instructions override applies only to the main session while the shared policy reaches every collaborator', async (t) => {
  const f = await projectFixture(t);
  const settings = new SettingsService({
    store: f.storage.records('settings'),
    events: f.events,
  });
  await settings.update({
    instructions: 'Shared policy',
  });
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);
  let rootRequests = 0;
  let helperRequests = 0;
  f.model('root', async (input) => {
    rootRequests++;
    if (rootRequests === 1) {
      assert.ok(input.messages[0].content.includes('Main-only role'));
      assert.ok(input.messages[0].content.includes('<session_instructions>\nMain-only role\n</session_instructions>'));
      assert.ok(input.messages[0].content.includes('<work_policy>\nShared policy\n</work_policy>'));
      return tool('session_start', {
        input: 'Summarize the task',
        modelId: 'helper',
        instructions: 'Helper rules.',
      });
    }

    const last = JSON.parse(input.messages.at(-1)!.content);
    if (rootRequests === 2)
      return tool('session_wait', {
        sessionId: last.sessionId,
      });

    assert.equal(last.result, 'Helper done');
    return reply('Root done');
  });
  f.model('helper', async (input) => {
    helperRequests++;
    if (helperRequests === 1) {
      const system = input.messages[0].content;
      assert.ok(system.includes('<work_policy>\nShared policy\n</work_policy>'));
      assert.ok(system.includes('Helper rules.'));
      assert.ok(system.includes('<session_instructions>\nHelper rules.\n</session_instructions>'));
      assert.ok(!system.includes('Main-only role'));
      return tool('session_start', {
        input: 'Draft a line',
        modelId: 'grandchild',
      });
    }

    const last = JSON.parse(input.messages.at(-1)!.content);
    if (helperRequests === 2)
      return tool('session_wait', {
        sessionId: last.sessionId,
      });

    assert.equal(last.result, 'Grandchild done');
    return reply('Helper done');
  });
  f.model('grandchild', async (input) => {
    const system = input.messages[0].content;
    assert.ok(system.includes('<work_policy>\nShared policy\n</work_policy>'));
    assert.ok(!system.includes('Helper rules.'));
    assert.ok(!system.includes('Main-only role'));
    return reply('Grandchild done');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
    options: { instructions: 'Main-only role' },
  })).run!;
  const finished = (await f.runs.wait({
    id: started.id,
  }))!;
  assert.equal(finished.result, 'Root done');
  const conversations = await f.sessions.list({
    runId: started.id,
  });
  assert.equal(conversations.length, 3);
  const main = conversations.find((session) => session.id === started.sessionId)!;
  const helper = conversations.find((session) => session.parentId === main.id)!;
  const grandchild = conversations.find((session) => session.parentId === helper.id)!;
  assert.equal(main.policy, 'Shared policy');
  assert.equal(main.instructions, 'Main-only role');
  assert.equal(helper.policy, 'Shared policy');
  assert.equal(helper.instructions, 'Helper rules.');
  assert.equal(grandchild.policy, 'Shared policy');
  assert.equal(grandchild.instructions, '');
});

test('a collaborator started from a saved agent description keeps its own instructions and the shared policy', async (t) => {
  const f = await projectFixture(t);
  const settings = new SettingsService({
    store: f.storage.records('settings'),
    events: f.events,
  });
  await settings.update({
    instructions: 'Shared policy',
  });
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);
  const description = await agents.save({
    name: 'Reviewer',
    description: 'Reviews work',
    instructions: 'Description rules.',
    tools: [],
  });
  let rootRequests = 0;
  f.model('root', async (input) => {
    rootRequests++;
    if (rootRequests === 1)
      return tool('agents_list');

    const last = JSON.parse(input.messages.at(-1)!.content);
    if (rootRequests === 2) {
      assert.deepEqual(last, [{ id: description.id, name: description.name, description: description.description, tools: [] }]);
      return tool('session_start', {
        input: 'Review the task',
        agentId: last[0].id,
        modelId: 'helper',
      });
    }

    if (rootRequests === 3) {
      assert.equal(last.agentId, description.id);
      return tool('session_wait', {
        sessionId: last.sessionId,
      });
    }

    assert.equal(last.result, 'Review done');
    return reply('Root done');
  });
  f.model('helper', async (input) => {
    const system = input.messages[0].content;
    assert.ok(system.includes('<work_policy>\nShared policy\n</work_policy>'));
    assert.ok(system.includes('Description rules.'));
    assert.deepEqual(input.tools, []);
    return reply('Review done');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  const finished = await f.runs.wait({
    id: started.id,
  });
  assert.equal(finished!.status, 'completed', finished!.error);
  const conversations = await f.sessions.list({
    runId: started.id,
  });
  const child = conversations.find((session) => session.parentId === started.sessionId)!;
  assert.equal(child.agentId, description.id);
  assert.equal(child.instructions, 'Description rules.');
  assert.equal(child.policy, 'Shared policy');
  assert.equal((await agents.get({
    id: description.id,
  }))!.instructions, 'Description rules.');
});

test('collaborator allowances bound truncated output and follow-ups without selecting an omitted profile', async (t) => {
  const f = fixture(t);
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  await agents.save({
    name: 'Any saved profile',
    description: 'Optional reusable rules',
    instructions: 'Saved rules must only apply when selected.',
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);

  let calls = 0;
  let reads = 0;
  f.tools.register({
    effect: 'read',
    definition: { name: 'inspect', description: 'Inspect', parameters: {} },
    async execute() {
      reads++;
      return { content: 'Observed facts' };
    },
  });
  f.model('helper', async (input) => {
    calls++;
    assert.ok(!input.messages[0].content.includes('Saved rules must only apply when selected.'));
    const assignment = input.messages.findLast((message) => message.role === 'user')!.content;
    if (calls === 1)
      assert.match(assignment, /at most 2 model requests/);

    if (calls === 3)
      assert.match(assignment, /at most 1 model requests/);

    if (calls === 4)
      assert.equal(assignment, 'Finish using the saved facts');

    if (calls === 2)
      return reply('', 'length');

    if (calls === 5)
      return reply('Finished after explicit follow-up');

    return tool('inspect');
  });
  const parent = await f.sessions.create();
  const context = { sessionId: parent.sessionId, workspace: '/tmp', signal: AbortSignal.timeout(5000) };
  const started = JSON.parse((await f.tools.execute({
    name: 'session_start',
    arguments: { input: 'Inspect the task', modelId: 'helper', readOnly: true, maxRequests: 2 },
    context,
  })).content);
  assert.equal(started.agentId, null);
  assert.equal(started.maxRequests, 2);
  const first = JSON.parse((await f.tools.execute({
    name: 'session_wait',
    arguments: { sessionId: started.sessionId },
    context,
  })).content);
  assert.equal(first.errorCode, 'TURN_ALLOWANCE_REACHED');
  assert.equal(first.result, undefined);
  assert.equal(calls, 2);
  assert.equal(reads, 1);
  const child = (await f.sessions.get({
    id: started.sessionId,
  }))!;
  assert.equal(child.instructions, '');
  assert.equal(child.access!.readOnly, true);

  const limited = await f.tools.execute({
    name: 'session_send',
    arguments: { sessionId: child.id, input: 'Inspect one more fact', maxRequests: 1 },
    context,
  });
  assert.equal(limited.isError, true);
  assert.equal(JSON.parse(limited.content).errorCode, 'TURN_ALLOWANCE_REACHED');
  assert.equal(calls, 3);
  assert.equal(reads, 2);

  const finished = await f.tools.execute({
    name: 'session_send',
    arguments: { sessionId: child.id, input: 'Finish using the saved facts' },
    context,
  });
  assert.equal(JSON.parse(finished.content).text, 'Finished after explicit follow-up');
  assert.equal(calls, 5, 'Omitting maxRequests on a new invocation does not reuse the previous cap.');
  assert.equal(reads, 3);
});

test('a reserved report request disables tools inside a collaborator allowance and applies independently to follow-ups', async (t) => {
  const f = fixture(t);
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);

  let calls = 0;
  let reads = 0;
  f.tools.register({
    effect: 'read',
    definition: { name: 'inspect', description: 'Inspect', parameters: {} },
    async execute() {
      reads++;
      return { content: 'Observed source' };
    },
  });
  f.model('helper', async (input) => {
    calls++;
    if (calls === 4 || calls === 5) {
      assert.deepEqual(input.tools, []);
      assert.match(input.messages.at(-1)!.content, /tool phase.*ended/i);
      assert.match(input.messages.at(-1)!.content, /incomplete|unverified/i);
      return reply('Plan from inspected source; test coverage remains unverified.');
    }

    assert.ok(input.tools.some((tool) => tool.name === 'inspect'));
    return calls === 6 ? reply('Ordinary follow-up') : tool('inspect');
  });
  const parent = await f.sessions.create();
  const context = { sessionId: parent.sessionId, workspace: '/tmp', signal: AbortSignal.timeout(5000) };
  const started = JSON.parse((await f.tools.execute({
    name: 'session_start',
    arguments: { input: 'Plan the change', modelId: 'helper', maxRequests: 4, reportRequests: 1 },
    context,
  })).content);
  assert.equal(started.reportRequests, 1);
  const waited = JSON.parse((await f.tools.execute({
    name: 'session_wait',
    arguments: { sessionId: started.sessionId },
    context,
  })).content);
  assert.equal(waited.status, 'completed');
  assert.equal(waited.result, 'Plan from inspected source; test coverage remains unverified.');
  assert.equal(reads, 3);
  assert.equal(calls, 4);

  const reportOnly = await f.tools.execute({
    name: 'session_send',
    arguments: { sessionId: started.sessionId, input: 'Summarize known evidence', maxRequests: 1, reportRequests: 1 },
    context,
  });
  assert.equal(JSON.parse(reportOnly.content).ok, true);
  const ordinary = await f.tools.execute({
    name: 'session_send',
    arguments: { sessionId: started.sessionId, input: 'An ordinary follow-up' },
    context,
  });
  assert.equal(JSON.parse(ordinary.content).text, 'Ordinary follow-up');
  assert.equal(calls, 6);
  assert.equal(reads, 3);
});

test('reserved reporting allows truncated-output continuation inside the same total allowance', async (t) => {
  const f = fixture(t);
  let calls = 0;
  let reads = 0;
  f.tools.register({
    effect: 'read',
    definition: { name: 'inspect', description: 'Inspect', parameters: {} },
    async execute() {
      reads++;
      return { content: 'Observed source' };
    },
  });
  f.model('helper', async (input) => {
    calls++;
    if (calls <= 2)
      return tool('inspect');

    assert.deepEqual(input.tools, []);
    return calls === 3 ? reply('', 'length') : reply('A completed evidence report');
  });
  const session = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: session.sessionId,
    input: 'Inspect and report',
    workspace: '/tmp',
    maxRequests: 4,
    reportRequests: 2,
  });
  assert.equal(result.text, 'A completed evidence report');
  assert.equal(calls, 4);
  assert.equal(reads, 2);
  const history = await f.sessions.history({
    sessionId: session.sessionId,
  });
  assert.equal(history.messages.filter((message) => /tool phase.*ended/i.test(message.content)).length, 1);
});

test('a truncated reserved report fails at the total cap without an extra finishing request', async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.model('helper', async (input) => {
    calls++;
    assert.deepEqual(input.tools, []);
    return reply('', 'length');
  });
  const session = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: session.sessionId,
    input: 'Report known evidence',
    workspace: '/tmp',
    maxRequests: 1,
    reportRequests: 1,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'TURN_ALLOWANCE_REACHED');
  assert.equal(calls, 1);
  assert.equal((await f.sessions.get({
    id: session.sessionId,
  }))!.result, undefined);
});

for (const dispatch of ['proposal', 'callback'])
  test(`reserved reporting denies ${dispatch} tool dispatch rather than only hiding definitions`, async (t) => {
    const f = fixture(t);
    let writes = 0;
    let calls = 0;
    f.tools.register({
      effect: 'write',
      definition: { name: 'save', description: 'Save', parameters: {} },
      async execute() {
        writes++;
        return { content: 'Saved' };
      },
    });
    f.models.register({
      id: 'native',
      name: 'Native fixture',
      model: 'native',
      contextTokens: 32768,
      outputTokens: 2048,
      backend: {
        id: 'fixture',
        revision: 'one',
        async complete(input) {
          calls++;
          assert.equal(input.readOnly, true);
          assert.deepEqual(input.tools, []);
          if (dispatch === 'callback') {
            const denied = await input.executeTool!({
              id: 'write',
              name: 'save',
              arguments: {},
            });
            assert.equal(denied.isError, true);
            return reply('No write was performed');
          }

          return calls === 1 ? tool('save') : reply('No write was performed');
        },
      },
    });
    const session = await f.sessions.create();
    const result = await f.sessions.run({
      sessionId: session.sessionId,
      input: 'Report only',
      workspace: '/tmp',
      maxRequests: 2,
      reportRequests: 2,
    });
    assert.equal(result.ok, true);
    assert.equal(writes, 0);
    assert.equal(calls, dispatch === 'proposal' ? 2 : 1);
  });

test('invalid collaborator allowances cannot create a child or append follow-up work', async (t) => {
  const f = fixture(t);
  f.model('idle', async () => {
    assert.fail('Invalid limits must fail before inference.');
  });
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);

  const parent = await f.sessions.create();
  const child = await f.sessions.create({
    parentId: parent.sessionId,
  });
  const before = await f.sessions.history({
    sessionId: child.sessionId,
  });
  for (const maxRequests of [0, -1, 1.5, '2', null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    for (const name of ['session_start', 'session_send']) {
      const result = await f.tools.execute({
        name,
        arguments: { input: 'Do not dispatch invalid work', sessionId: child.sessionId, maxRequests },
        context: { sessionId: parent.sessionId, workspace: '/tmp', signal: AbortSignal.timeout(5000) },
      });
      assert.equal(result.isError, true);
      assert.match(result.content, /maxRequests must be a positive safe integer/);
    }

  for (const allowance of [{ reportRequests: 1 }, ...[0, -1, 1.5, '1', null, NaN, Infinity, 5].map((reportRequests) => ({ maxRequests: 4, reportRequests }))])
    for (const name of ['session_start', 'session_send']) {
      const result = await f.tools.execute({
        name,
        arguments: { input: 'Invalid report reserve', sessionId: child.sessionId, ...allowance },
        context: { sessionId: parent.sessionId, workspace: '/tmp', signal: AbortSignal.timeout(5000) },
      });
      assert.equal(result.isError, true);
      assert.match(result.content, /reportRequests/);
    }

  for (const allowance of [{ maxRequests: 0 }, { maxRequests: 4, reportRequests: 5 }, { reportRequests: 1 }]) {
    const result = await f.sessions.run({
      sessionId: child.sessionId,
      input: 'Invalid direct allowance',
      workspace: '/tmp',
      ...allowance,
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'INVALID_TURN_ALLOWANCE');
  }

  assert.equal((await f.sessions.list()).length, 2);
  assert.deepEqual(await f.sessions.history({
    sessionId: child.sessionId,
  }), before);
});

test('an explicit empty instructions override keeps the main session without run instructions but leaves the shared policy', async (t) => {
  const f = await projectFixture(t);
  const settings = new SettingsService({
    store: f.storage.records('settings'),
    events: f.events,
  });
  await settings.update({
    instructions: 'Application default policy',
  });
  f.model('local', async (input) => {
    assert.ok(input.messages[0].content.includes('Application default policy'));
    return reply('Done');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
    options: { instructions: '' },
  })).run!;
  await f.runs.wait({
    id: started.id,
  });
  const session = await f.sessions.get({
    id: started.sessionId,
  });
  assert.equal(session!.instructions, '');
  assert.equal(session!.policy, 'Application default policy');
});

test('application default instructions become the shared policy of every conversation in a run', async (t) => {
  const f = await projectFixture(t);
  const settings = new SettingsService({
    store: f.storage.records('settings'),
    events: f.events,
  });
  await settings.update({
    instructions: 'Application default policy',
  });
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);
  let rootRequests = 0;
  f.model('root', async (input) => {
    rootRequests++;
    if (rootRequests === 1)
      return tool('session_start', {
        input: 'Summarize the task',
        modelId: 'helper',
      });

    const last = JSON.parse(input.messages.at(-1)!.content);
    if (rootRequests === 2)
      return tool('session_wait', {
        sessionId: last.sessionId,
      });

    return reply('Root done');
  });
  f.model('helper', async (input) => {
    assert.ok(input.messages[0].content.includes('<work_policy>\nApplication default policy\n</work_policy>'));
    return reply('Helper done');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  await f.runs.wait({
    id: started.id,
  });
  const conversations = await f.sessions.list({
    runId: started.id,
  });
  const child = conversations.find((session) => session.parentId === started.sessionId)!;
  assert.equal(child.policy, 'Application default policy');
  assert.equal(child.instructions, '');
});

test('oversized tool output becomes a range-readable receipt while ordinary output stays inline', async (t) => {
  const f = fixture(t);
  const full = 'a'.repeat(20_000);
  const small = 'Compact result';
  let saveCalls = 0;
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: {} },
    async execute() {
      saveCalls++;
      return { content: saveCalls === 1 ? full : small };
    },
  });
  let requests = 0;
  let receiptId = '';
  f.model('local', async (input) => {
    requests++;
    if (requests === 1)
      return tool('save');

    if (requests === 2) {
      const message = input.messages.find((entry) => entry.role === 'tool')!;
      const parsed = JSON.parse(message.content);
      receiptId = parsed.receipt;
      assert.equal(parsed.bytes, 20_000);
      assert.equal(parsed.isError, undefined);
      assert.ok(parsed.head.startsWith('aaa'));
      assert.ok(parsed.tail.endsWith('aaa'));
      return tool('receipt_read', {
        receipt: receiptId,
        offset: 19_990,
        limit: 20,
      });
    }

    if (requests === 3) {
      const message = input.messages.at(-1)!;
      assert.equal(message.role, 'tool');
      const parsed = JSON.parse(message.content);
      assert.equal(parsed.receipt, receiptId);
      assert.equal(parsed.offset, 19_990);
      assert.equal(parsed.total, 20_000);
      assert.equal(parsed.content, 'a'.repeat(10));
      return tool('save');
    }

    const message = input.messages.at(-1)!;
    assert.equal(message.role, 'tool');
    assert.equal(message.content, 'Compact result');
    return reply('Done');
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Complete the task',
    workspace: '/tmp',
  });
  assert.equal(result.text, 'Done');
  const saved = await f.receipts.get(receiptId);
  assert.equal(saved?.content, full);
  assert.equal(saved?.sessionId, created.sessionId);
});

test('a failing oversized command keeps its exit code in the receipt and is readable again', async (t) => {
  const f = fixture(t);
  const output = JSON.stringify({
    exitCode: 1,
    stdout: '',
    stderr: 'e'.repeat(20_000),
  });
  f.tools.register({
    effect: 'command',
    definition: { name: 'fail', description: 'Fail', parameters: {} },
    async execute() {
      return { content: output, isError: true, exitCode: 1 };
    },
  });
  let requests = 0;
  let receiptId = '';
  f.model('local', async (input) => {
    requests++;
    if (requests === 1)
      return tool('fail');

    const message = input.messages.find((entry) => entry.role === 'tool')!;
    const parsed = JSON.parse(message.content);
    receiptId = parsed.receipt;
    assert.equal(parsed.isError, true);
    assert.equal(parsed.exitCode, 1);
    assert.ok(parsed.tail.includes('eee'));
    return reply('Noted the failure');
  });
  const created = await f.sessions.create();
  const result = await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Run the command',
    workspace: '/tmp',
  });
  assert.equal(result.text, 'Noted the failure');
  const read = await f.tools.execute({
    name: 'receipt_read',
    arguments: { receipt: receiptId, offset: 0, limit: 26 },
    context: {
      sessionId: created.sessionId,
      workspace: '/tmp',
      signal: new AbortController().signal,
    },
  });
  assert.equal(read.isError, undefined);
  assert.ok(read.content.includes('"exitCode":1'));
});

test('a receipt is readable only inside the conversation that produced it', async (t) => {
  const f = fixture(t);
  const full = 'z'.repeat(20_000);
  let receiptId = '';
  f.tools.register({
    effect: 'write',
    definition: { name: 'save', description: 'Save', parameters: {} },
    async execute() {
      return { content: full };
    },
  });
  f.model('local', async (input) => {
    if (!receiptId) {
      const message = input.messages.find((entry) => entry.role === 'tool')!;
      receiptId = JSON.parse(message.content).receipt;
    }

    return receiptId ? reply('Done') : tool('save');
  });
  const created = await f.sessions.create();
  await f.sessions.run({
    sessionId: created.sessionId,
    input: 'Complete the task',
    workspace: '/tmp',
  });
  const other = await f.sessions.create();
  const denied = await f.tools.execute({
    name: 'receipt_read',
    arguments: { receipt: receiptId },
    context: {
      sessionId: other.sessionId,
      workspace: '/tmp',
      signal: new AbortController().signal,
    },
  });
  assert.equal(denied.isError, true);
  assert.equal(denied.content, 'No saved receipt with this id in this conversation.');
});

test('run completion stops background collaborators before declaring the attempt complete', async (t) => {
  const f = await projectFixture(t);
  const agents = new AgentService({
    store: f.storage.records('agents'),
    events: f.events,
  });
  for (const entry of sessionTools({
    sessions: f.sessions,
    models: f.models,
    agents,
    events: f.events,
  }))
    f.tools.register(entry);
  let childStarted!: () => void;
  const entered = new Promise<void>((resolve) => {
    childStarted = resolve;
  });
  let rootRequests = 0;
  let aborted = false;
  f.model('root', async () => {
    if (++rootRequests === 1)
      return tool('session_start', {
        input: 'Long work',
        modelId: 'helper',
      });

    await entered;
    return reply('Enough work is done');
  });
  f.model('helper', async ({ signal }) => {
    childStarted();
    await new Promise<void>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          reject(signal.reason);
        },
        {
          once: true,
        },
      );
    });
    return reply('Unreachable');
  });
  const started = (await f.runs.start({
    taskId: f.task.id,
  })).run!;
  assert.equal((await f.runs.wait({
    id: started.id,
  }))!.status, 'completed');
  assert.equal(aborted, true);
  assert.equal(
    (await f.sessions.list({
      runId: started.id,
    })).find((session) => session.parentId)!.status,
    'interrupted',
  );
});

test(
  'real sandboxed file tools edit a workspace without exposing source writes or private files',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const f = await projectFixture(t);
    const privateFile = path.join(f.root, '.env');
    await fs.writeFile(privateFile, 'private-test-value');
    const commands = new SandboxedCommands({
      privatePaths: [path.join(f.directory, 'private')],
    });
    t.after(() => commands.close());
    for (const entry of fileTools({
      commands,
      projects: f.projects,
    }))
      f.tools.register(entry);
    let requests = 0;
    f.model('local', async (input) => {
      switch (++requests) {
        case 1:
          return tool('write_file', {
            path: 'result.txt',
            content: 'Changed by tool',
          });
        case 2:
          assert.equal(input.messages.at(-1)!.role, 'tool');
          return tool('read_file', {
            path: 'result.txt',
          });
        case 3:
          assert.ok(input.messages.at(-1)!.content.includes('Changed by tool'));
          return tool('write_file', {
            path: '.buro/verification.txt',
            content: 'Temporary verification data',
          });
        case 4:
          return reply('Done');
        default:
          throw new Error('Unexpected request');
      }
    });
    const started = (await f.runs.start({
      taskId: f.task.id,
    })).run!;
    assert.equal((await f.runs.wait({
      id: started.id,
    }))!.status, 'completed');
    assert.equal(
      await fs.readFile(path.join(started.workspace, 'result.txt'), 'utf8'),
      'Changed by tool',
    );
    assert.equal(await fs.readFile(path.join(f.root, 'result.txt'), 'utf8'), 'original');
    assert.equal(
      await fs.readFile(path.join(started.workspace, '.buro/verification.txt'), 'utf8'),
      'Temporary verification data',
    );
    const snapshot = await new GitChanges().inspect({
      workspace: started.workspace,
      base: started.base,
    });
    assert.deepEqual(
      snapshot.files?.map((file) => file.path),
      ['result.txt'],
    );
    const readSecret = await commands.run({
      workspace: started.workspace,
      source: f.root,
      argv: ['/bin/cat', privateFile],
      signal: new AbortController().signal,
      readOnly: true,
    });
    assert.notEqual(readSecret.exitCode, 0);
    assert.ok(!readSecret.stdout.includes('private-test-value'));
    const outsideWrite = await commands.run({
      workspace: started.workspace,
      source: f.root,
      argv: ['/bin/sh', '-c', 'echo changed > "$PROJECT_ROOT/result.txt"'],
      signal: new AbortController().signal,
    });
    assert.notEqual(outsideWrite.exitCode, 0);
    assert.equal(await fs.readFile(path.join(f.root, 'result.txt'), 'utf8'), 'original');
  },
);
