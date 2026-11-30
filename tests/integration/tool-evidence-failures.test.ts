import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commandTools } from '../../modules/commands/command-tools.ts';
import { verificationTools, type Verification } from '../../modules/commands/verification-tools.ts';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';
import { fileTools } from '../../modules/files/file-tools.ts';
import { SqliteStorage } from '../../modules/storage/sqlite-storage.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { SessionToolExecution } from '../../modules/sessions/tool-execution.ts';
import { ActivityLog } from '../../modules/sessions/activity-log.ts';
import { ToolRegistry } from '../../modules/tools/registry.ts';
import { EventBus } from '../../modules/events/bus.ts';
import type { ToolReceipt } from '../../modules/sessions/receipts.ts';
import type { Activity } from '#shared/contracts';

const fixture = async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-tool-evidence-'));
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
  await fs.writeFile(path.join(directory, 'source.txt'), 'Source\n');
  await safeGit(['init', '-q'], {
    cwd: directory,
  });
  await safeGit(['add', '.'], {
    cwd: directory,
  });
  await safeGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture'], {
    cwd: directory,
  });
  return { directory, storage };
};

test('verification rejects a real failed pipeline that an ordinary shell tail masks', async (t) => {
  const f = await fixture(t);
  const commands = new SandboxedCommands();
  t.after(() => commands.close());
  const projects = { get: async () => undefined };
  const context = { workspace: f.directory, sessionId: 'fixture', signal: AbortSignal.timeout(10000) };
  const command = 'false | tail -n 1; printf SHOULD_NOT_RUN';
  const ordinary = commandTools({
    commands,
    projects,
  }).find((tool) => tool.definition.name === 'command')!;
  const shell = await ordinary.execute({
    arguments: { command },
    context,
  });
  assert.equal(shell.exitCode, 0);
  const shellOutput = JSON.parse(shell.content);
  assert.equal(shellOutput.exitCodeScope, 'shell');
  assert.equal(shellOutput.stdout, 'SHOULD_NOT_RUN');
  assert.match(shellOutput.hint, /verification_run/);

  const records = f.storage.records<Verification>('verification');
  const verify = verificationTools({
    commands,
    projects,
    store: records,
  }).find((tool) => tool.definition.name === 'verification_run')!;
  for (let attempt = 0; attempt < 2; attempt++) {
    const check = await verify.execute({
      arguments: { command, reuse: true },
      context,
    });
    assert.equal(check.isError, true);
    assert.equal(check.command!.exitCode, 1);
    assert.equal(JSON.parse(check.content).reused, false);
    assert.equal(JSON.parse(JSON.parse(check.content).output).stdout, '');
  }
  assert.deepEqual(await records.list(), []);
});

for (const mode of ['canceled-capture', 'failed-cache-save'])
  test(`verification preserves a completed check after ${mode}`, async (t) => {
    const f = await fixture(t);
    const controller = new AbortController();
    const records = f.storage.records<Verification>('verification');
    let executions = 0;
    const tools = verificationTools({
      projects: { get: async () => undefined },
      store: mode === 'failed-cache-save' ? { ...records, async save() { throw new Error('Receipt storage unavailable'); } } : records,
      commands: {
        async run() {
          executions++;
          if (mode === 'canceled-capture')
            controller.abort();

          return { stdout: 'Actual check completed', stderr: '', exitCode: 0 };
        },
        async close() {},
      },
    });
    const tool = tools.find((entry) => entry.definition.name === 'verification_run')!;
    const execute = () => tool.execute({
      arguments: { command: 'check', reuse: true },
      context: { workspace: f.directory, sessionId: 'fixture', signal: controller.signal },
    });
    const observed = await execute();
    assert.equal(observed.isError, false);
    assert.equal(observed.command?.exitCode, 0);
    assert.equal(observed.command?.failed, false);
    const output = JSON.parse(observed.content);
    assert.equal(JSON.parse(output.output).stdout, 'Actual check completed');
    assert.match(output.note, /could not be confirmed/i);
    assert.equal((await records.list()).length, 0);
    assert.equal(executions, 1);
    if (mode === 'failed-cache-save') {
      assert.equal(JSON.parse((await execute()).content).reused, false);
      assert.equal(executions, 2, 'An unavailable reusable receipt cannot become a cache hit.');
    }
  });

test('an interrupted zero-exit command remains interrupted and reports its actual read-only policy', async () => {
  const commands = {
    async run(input) {
      assert.equal(input.readOnly, true);
      return { stdout: 'Partial output', stderr: '', exitCode: 0, interrupted: true };
    },
    async close() {},
  };
  const projects = { get: async () => undefined };
  const tool = commandTools({
    commands,
    projects,
  }).find((entry) => entry.definition.name === 'command_read')!;
  const observed = await tool.execute({
    arguments: { command: 'check' },
    context: { workspace: '.', sessionId: 'fixture', signal: new AbortController().signal },
  });
  assert.equal(observed.isError, true);
  assert.equal(observed.command?.exitCode, 0, 'Keep the observed exit code instead of inventing another one.');
  assert.equal(observed.command?.failed, true);
  assert.equal(observed.command?.interrupted, true);
  assert.equal(observed.command?.readOnly, true);
  const content = JSON.parse(observed.content);
  assert.equal(content.readOnly, true);
  assert.match(content.hint, /verification_run/);
  const file = fileTools({
    commands,
    projects,
  }).find((entry) => entry.definition.name === 'read_file')!;
  assert.equal((await file.execute({
    arguments: { path: 'source.txt' },
    context: { workspace: '.', sessionId: 'fixture', signal: new AbortController().signal },
  })).isError, true);
});

test('unavailable tools advertise only the caller allowed names and perform no action', async () => {
  const tools = new ToolRegistry();
  let executions = 0;
  for (const [name, effect] of [['inspect', 'read'], ['private_writer', 'write']] as const)
    tools.register({
      definition: { name, description: 'Fixture', parameters: {} },
      effect,
      async execute() {
        executions++;
        return { content: 'Executed' };
      },
    });
  const result = await tools.execute({
    name: 'bash',
    arguments: {},

    names: ['inspect'],
    context: { workspace: '.', sessionId: 'fixture', readOnly: true, signal: new AbortController().signal },
  });
  assert.equal(result.isError, true);
  assert.match(result.content, /inspect/);
  assert.doesNotMatch(result.content, /private_writer/);
  assert.equal(executions, 0);
});

test('dispatch cannot widen the context tool scope through an omitted or broader names filter', async () => {
  const tools = new ToolRegistry();
  let executions = 0;
  for (const name of ['inspect', 'write'])
    tools.register({
      definition: { name, description: 'Fixture', parameters: {} },

      effect: 'read',
      async execute({ context }) {
        executions++;
        return { content: JSON.stringify(context.tools) };
      },
    });
  const context = { workspace: '.', sessionId: 'fixture', tools: ['inspect'], signal: new AbortController().signal };
  for (const names of [undefined, ['inspect', 'write']])
    assert.equal((await tools.execute({
      name: 'write',
      arguments: {},
      context,
      names,
    })).isError, true);

  assert.equal(executions, 0);
  const inherited = await tools.execute({
    name: 'inspect',
    arguments: {},
    context: { ...context, tools: ['inspect', 'write'] },
    names: ['inspect'],
  });
  assert.deepEqual(JSON.parse(inherited.content), ['inspect']);
  assert.equal(executions, 1);
  assert.deepEqual(context.tools, ['inspect']);
});

test('receipt persistence failure retains the full observed tool output without a dangling receipt', async (t) => {
  const f = await fixture(t);
  const tools = new ToolRegistry();
  const output = 'Observed output '.repeat(2000);
  let executions = 0;
  tools.register({
    definition: { name: 'write', description: 'Fixture', parameters: {} },

    effect: 'write',
    async execute() {
      executions++;
      return { content: output, exitCode: 0 };
    },
  });
  const receipts = f.storage.records<ToolReceipt>('receipts');
  const activity = new ActivityLog({
    store: f.storage.records('activity'),
  });
  const execution = new SessionToolExecution({
    tools,
    activity,

    events: new EventBus(),
    receipts: { ...receipts, async save() { throw new Error('Receipt storage unavailable'); } },
  });
  t.after(() => execution.close());
  const result = await execution.execute({
    session: { id: 'fixture', modelId: 'fixture', instructions: '', messageCount: 0, status: 'running', createdAt: 'now', updatedAt: 'now', messages: [] },
    call: { id: 'one', name: 'write', arguments: {} },
    context: { sessionId: 'fixture', workspace: f.directory, signal: new AbortController().signal },
  });
  assert.equal(result.session.messages.at(-1)?.content, output);
  assert.equal((await activity.list()).filter((entry) => entry.type === 'tool.completed').length, 1);
  assert.equal((await receipts.list()).length, 0);
  assert.equal(executions, 1);
});

test('verification still refuses execution when a prior cache entry cannot be invalidated', async (t) => {
  const f = await fixture(t);
  let executions = 0;
  const records = f.storage.records<Verification>('verification');
  const tool = verificationTools({
    projects: { get: async () => undefined },
    store: { ...records, async delete() { throw new Error('Invalidation unavailable'); } },
    commands: {
      async run() {
        executions++;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
      async close() {},
    },
  }).find((entry) => entry.definition.name === 'verification_run')!;
  await assert.rejects(tool.execute({
    arguments: { command: 'check' },
    context: { workspace: f.directory, sessionId: 'fixture', signal: new AbortController().signal },
  }), /Invalidation unavailable/);
  assert.equal(executions, 0);
});

test('failure to save the canonical action start still prevents dispatch', async (t) => {
  const f = await fixture(t);
  let executions = 0;
  const tools = new ToolRegistry();
  tools.register({
    definition: { name: 'write', description: 'Fixture', parameters: {} },
    effect: 'write',
    async execute() {
      executions++;
      return { content: 'Changed' };
    },
  });
  const records = f.storage.records<Activity>('activity');
  const execution = new SessionToolExecution({
    tools,
    events: new EventBus(),
    activity: new ActivityLog({
      store: { ...records, async save() { throw new Error('Journal unavailable'); } },
    }),
  });
  t.after(() => execution.close());
  await assert.rejects(execution.execute({
    session: { id: 'fixture', modelId: 'fixture', instructions: '', messageCount: 0, status: 'running', createdAt: 'now', updatedAt: 'now', messages: [] },
    call: { id: 'one', name: 'write', arguments: {} },
    context: { sessionId: 'fixture', workspace: f.directory, signal: new AbortController().signal },
  }), /Journal unavailable/);
  assert.equal(executions, 0);
});
