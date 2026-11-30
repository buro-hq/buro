import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../modules/application/create-application.ts';
import { ModelBackend } from '../../modules/engines/model-backend.ts';
import { safeGit } from '../../modules/repositories/git.ts';
import { actionCases, actionVerdict } from '../../tooling/research/action-cases.mjs';
import { workflowCases, workflowVerdict } from '../../tooling/research/workflow-cases.mjs';

for (const entry of [...actionCases('FRESH_ACTION_TOKEN'), ...workflowCases('FRESH_ACTION_TOKEN').slice(0, 2)])
  test(`action contract: ${entry.id} accepts real effects and rejects a bare success report`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-action-contract-'));
    const source = path.join(directory, 'source');
    for (const [relative, text] of Object.entries(entry.files)) {
      const filename = path.join(source, relative);
      await fs.mkdir(path.dirname(filename), {
        recursive: true,
      });
      await fs.writeFile(filename, text as string);
    }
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
      directory: path.join(directory, 'data'),
      transports: [{ id: 'fixture', create: () => new ModelBackend({
        retries: 0,
        provider: {
          id: 'fixture',
          revision: 'fixture',
          local: true,
          async complete(input) {
            const observed = input.messages.filter((message) => message.role === 'tool');
            const tool = (name: string, args: unknown) => ({ model: 'fixture', finish: 'tools' as const, message: { role: 'assistant' as const, content: '', toolCalls: [{ id: 'call-' + observed.length, name, arguments: args }] } });
            const done = () => ({ model: 'fixture', finish: 'stop' as const, message: { role: 'assistant' as const, content: 'Observed FRESH_ACTION_TOKEN' } });
            const requested = input.messages.at(-1)?.content ?? '';
            if (entry.kind === 'workflow') {
              const child = input.tools.length === 1 && input.tools[0].name === 'read_file';
              if (child)
                return observed.length
                  ? done()
                  : tool('read_file', {
                      path: 'src/value.mjs',
                    });

              if (!observed.length)
                return tool('read_file', {
                  path: 'src/value.mjs',
                });

              const started = observed.find((message) => message.toolName === 'session_start');
              if (entry.mode === 'team' && !started)
                return tool('session_start', {
                  input: 'Read src/value.mjs and identify the defect. Do not delegate.',
                  readOnly: true,
                  tools: ['read_file'],
                });

              if (entry.mode === 'team' && !observed.some((message) => message.toolName === 'session_wait'))
                return tool('session_wait', {
                  sessionId: JSON.parse(started!.content.split('\n')[0]).sessionId,
                });

              if (!observed.some((message) => message.toolName === 'edit_file'))
                return tool('edit_file', {
                  path: 'src/value.mjs',
                  find: 'return 1;',
                  replace: 'return 2;',
                });

              if (!observed.some((message) => message.toolName === 'verification_run'))
                return tool('verification_run', {
                  command: 'npm test && npm run lint',
                });

              return done();
            }

            if (entry.id === 'collaborator') {
              if (requested === 'Read facts/token.txt and return the token.' || observed[0]?.toolName === 'read_file')
                return observed.length
                  ? done()
                  : tool('read_file', {
                      path: 'facts/token.txt',
                    });

              if (!observed.length)
                return tool('session_start', {
                  input: 'Read facts/token.txt and return the token.',
                  readOnly: true,
                  tools: ['read_file'],
                });

              if (observed.length === 1)
                return tool('session_wait', {
                  sessionId: JSON.parse(observed[0].content.split('\n')[0]).sessionId,
                });

              return done();
            }

            if (!observed.length)
              return tool('read_file', {
                path: entry.id === 'read' ? 'facts/token.txt' : entry.id === 'edit' ? 'src/value.mjs' : 'package.json',
              });

            if (observed.length === 1 && entry.id === 'edit')
              return tool('edit_file', {
                path: 'src/value.mjs',
                find: '  return 1;',
                replace: '  return 2;',
              });

            if (observed.length === 1 && entry.id === 'command')
              return tool('command', {
                command: 'npm test',
              });

            return done();
          },
        },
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
      default: true,
    });
    await app.settings.update({
      review: { enabled: false },
    });
    const project = await app.projects.connect({
      root: source,
    });
    const task = await app.tasks.create({
      projectId: project.project!.id,
      title: entry.title,
      description: entry.description,
    });
    const started = await app.runs.start({
      taskId: task.id,
      options: { modelId: 'fixture', budget: { maxRequests: entry.maxRequests } },
    });
    assert.equal(started.ok, true, started.error);
    const run = (await app.runs.wait({
      id: started.run!.id,
    }))!;
    const changes = await app.results.inspect({
      runId: run.id,
    });
    const files = Object.fromEntries(await Promise.all(Object.keys(entry.files).map(async (file) => [file, await fs.readFile(path.join(run.workspace, file), 'utf8')])));
    const sessions = await app.sessions.list({
      runId: run.id,
    });
    const activities = await app.activity.list({
      runId: run.id,
    });
    const verdict = entry.kind === 'workflow' ? workflowVerdict : actionVerdict;
    const result = verdict({
      entry,
      run,
      sessions,
      activities,
      files,
      changedPaths: changes.files!.map((file) => file.path),
    });
    assert.equal(result.passed, true, JSON.stringify({
      result,
      error: run.error,
      activities,
    }));
    if (entry.kind === 'workflow') {
      const withCommand = (command: string) => activities.map((row) => row.type === 'tool.completed' && row.data.result.command
        ? { ...row, data: { ...row.data, call: { ...row.data.call, arguments: { command } }, result: { ...row.data.result, command: { ...row.data.result.command, command } } } }
        : row);
      const inspectCommand = (command: string) => workflowVerdict({
        entry,
        run,
        sessions,
        activities: withCommand(command),
        files,
        changedPaths: changes.files!.map((file) => file.path),
      });
      assert.equal(inspectCommand(`node --test ${path.join(run.workspace, 'checks/value.test.mjs')} && node ${path.join(run.workspace, 'checks/style.mjs')}`).passed, true);
      assert.equal(inspectCommand('node --test /outside/checks/value.test.mjs && node /outside/checks/style.mjs').passed, false);
      assert.equal(inspectCommand('echo CHECK_OK_FRESH_ACTION_TOKEN STYLE_OK_FRESH_ACTION_TOKEN').passed, false);
    }

    if (entry.id === 'command') {
      const fabricated = activities.map((row) => row.type === 'tool.completed' && row.data.call.name === 'command'
        ? { ...row, data: { ...row.data, call: { ...row.data.call, arguments: { command: 'echo CHECK_OK_FRESH_ACTION_TOKEN' } } } }
        : row);
      assert.equal(actionVerdict({
        entry,
        run,
        sessions,
        activities: fabricated,
        files,
        changedPaths: [],
      }).passed, false);
    }

    assert.equal(verdict({
      entry,
      run,
      sessions: [],
      activities: [],
      files,
      changedPaths: [],
    }).passed, false);
    assert.equal(verdict({
      entry,
      run,
      sessions,
      activities,
      files: { ...files, 'checks/value.test.mjs': 'altered' },
      changedPaths: ['checks/value.test.mjs'],
    }).passed, false);
  });
