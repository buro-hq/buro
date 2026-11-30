import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { CommandInput } from '#modules/commands';
import type { Workspaces } from '#modules/workspaces';
import { presetApplication } from '../fixtures/preset-application.ts';

test('composition uses supplied workspace and command ports and closes their owned resources once', async (t) => {
  const workspaces: Parameters<Workspaces['create']>[0][] = [];
  const commands: CommandInput[] = [];
  let closed = 0;
  const f = await presetApplication(t, {
    commands: {
      async run(input) {
        commands.push(input);
        return { stdout: 'Adapter output', stderr: '', exitCode: 0 };
      },
      async close() { closed++; },
    },
    workspaces: {
      async create(input) {
        workspaces.push(input);
        return { ok: true, workspace: { path: path.join(input.root, 'isolated', input.runId), source: input.root, base: 'fixture' } };
      },
    },
  });
  const source = await fs.realpath(f.root);
  const first = await f.app.runs.start({
    taskId: f.taskId,
    options: { review: { enabled: false } },
  });
  const finished = await f.app.runs.wait({
    id: first.run!.id,
  });
  assert.equal(finished!.status, 'completed');
  assert.equal(finished!.workspace, path.join(source, 'isolated', finished!.id));
  assert.ok(workspaces[0].signal instanceof AbortSignal);
  const result = await f.app.tools.execute({
    name: 'command',
    arguments: { command: 'printf fixture' },
    context: { sessionId: finished!.sessionId, projectId: finished!.projectId, workspace: finished!.workspace, signal: AbortSignal.timeout(5000) },
  });
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].argv, ['/bin/sh', '-c', 'printf fixture']);
  assert.equal(commands[0].source, source);
  assert.equal(commands[0].workspace, finished!.workspace);
  assert.equal(JSON.parse(result.content).stdout, 'Adapter output');
  assert.deepEqual(result.command, {
    command: 'printf fixture',
    exitCode: 0,
    failed: false,
    readOnly: false,
  });
  const second = await f.app.runs.retry({
    id: finished!.id,
  });
  await f.app.runs.wait({
    id: second.run!.id,
  });
  assert.equal(workspaces[1].previous!.path, finished!.workspace);
  await f.app.close();
  await f.app.close();
  assert.equal(closed, 1);
});
