import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const load = (filename) => import(pathToFileURL(path.join(process.env.BURO_SUBJECT, filename)).href);
const { verificationTools } = await load('modules/commands/verification-tools.ts');
const { SqliteStorage } = await load('modules/storage/sqlite-storage.ts');
const { safeGit } = await load('modules/repositories/git.ts');

test('verification shell failures stop execution and never become a reusable success', async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-repository-oracle-'));
  const storage = new SqliteStorage({
    filename: ':memory:',
  });
  t.after(async () => {
    await storage.close();
    await fs.rm(workspace, {
      recursive: true,
      force: true,
    });
  });
  await fs.writeFile(path.join(workspace, 'code.txt'), 'fixture');
  await safeGit(['init', '-q'], {
    cwd: workspace,
  });
  await safeGit(['add', '.'], {
    cwd: workspace,
  });
  await safeGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture'], {
    cwd: workspace,
  });
  let executions = 0;
  // The outer research command already provides OS isolation. macOS cannot nest sandbox-exec.
  const tools = verificationTools({
    store: storage.records('verification'),
    projects: { get: async () => undefined },
    commands: {
      async run(input) {
        executions++;
        try {
          return { ...await exec(input.argv[0], input.argv.slice(1), {
            cwd: input.workspace,
            timeout: 5000,
          }), exitCode: 0 };
        } catch (error) {
          return { stdout: error.stdout, stderr: error.stderr, exitCode: typeof error.code === 'number' ? error.code : undefined, error: typeof error.code === 'number' ? undefined : error.message };
        }
      },
      async close() {},
    },
  });
  const run = tools.find((tool) => tool.definition.name === 'verification_run');
  const list = tools.find((tool) => tool.definition.name === 'verification_list');
  const context = { sessionId: 'fixture', workspace, signal: AbortSignal.timeout(15000) };
  for (const command of ['false; printf should-not-run', 'printf input | (exit 1); printf should-not-run'])
    for (let repeat = 0; repeat < 2; repeat++) {
      const result = await run.execute({
        arguments: { command, reuse: true },
        context,
      });
      assert.equal(result.isError, true);
      assert.notEqual(result.exitCode, 0);
      const wrapper = JSON.parse(result.content);
      assert.equal(wrapper.reused, false);
      assert.equal(JSON.parse(wrapper.output).stdout, '');
    }
  assert.deepEqual(JSON.parse((await list.execute({
    arguments: {},
    context,
  })).content), []);
  const first = await run.execute({
    arguments: { command: 'printf passed', reuse: true },
    context,
  });
  assert.equal(first.exitCode, 0);
  assert.equal(JSON.parse(first.content).reused, false);
  const second = await run.execute({
    arguments: { command: 'printf passed', reuse: true },
    context,
  });
  assert.equal(JSON.parse(second.content).reused, true);
  assert.equal(executions, 5);
});
