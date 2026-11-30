import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { modelTransports } from '../../modules/models/transports.ts';
import { createApplication } from '../../modules/application/create-application.ts';
import { startApiServer } from '../../modules/api/server.ts';
import { localPort } from '../fixtures/local-port.ts';

const exec = promisify(execFile);

test(
  'feature UI connects a project, edits intent, runs an agent, reads its conversation and explicitly applies isolated changes',
  {
    timeout: 90000,
  },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-feature-ui-'));
    const root = path.join(directory, 'source');
    t.after(() => fs.rm(directory, {
      recursive: true,
      force: true,
    }));
    await fs.mkdir(root);
    await exec('git', ['init', '-q', root]);
    await fs.writeFile(path.join(root, 'README.md'), 'Initial\n');
    await exec('git', ['add', '.'], {
      cwd: root,
    });
    await exec(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-qm',
        'Initial',
      ],
      {
        cwd: root,
      },
    );
    const app = await createApplication({
      directory: path.join(directory, 'state'),
      transports: [
        ...modelTransports(),
        {
          id: 'fixture',
          create({ configuration }) {
            return {
              id: configuration.id,
              revision: configuration.revision,
              async complete(request) {
                if (request.messages[0]?.content.includes('Independently review the actual task result'))
                  return {
                    model: 'fixture',
                    finish: 'stop',
                    message: {
                      role: 'assistant',
                      content: request.schema
                        ? JSON.stringify({
                            summary: 'Independent review completed.',
                            findings: [],
                          })
                        : 'Inspected the implementation.',
                    },
                  };

                if (!request.messages.some((message) => message.role === 'tool'))
                  return {
                    model: 'fixture',
                    finish: 'tools',
                    message: {
                      role: 'assistant',
                      content: '',
                      toolCalls: [
                        {
                          id: 'save-checkpoint',
                          name: 'work_update',
                          arguments: {
                            expectedRevision: 0,
                            summary: 'The result file has been requested.',
                            openQuestions: ['Does the result file contain the requested text?'],
                            evidence: ['result.txt'],
                            nextCheck: { reason: 'Confirm the file content before reporting completion.', command: 'cat result.txt' },
                          },
                        },
                        {
                          id: 'write-file',
                          name: 'write_file',
                          arguments: {
                            path: 'result.txt',
                            content: 'Finished through the common tool loop\n',
                          },
                        },
                        { id: 'version-check', name: 'verification_run', arguments: { command: 'node --version' } },
                      ],
                    },
                  };

                const observed = request.messages.filter(
                  (message) => message.role === 'tool',
                ).length;
                if (observed < 28)
                  return {
                    model: 'fixture',
                    finish: 'tools',
                    message: {
                      role: 'assistant',
                      content: '',
                      toolCalls: [
                        { id: 'observe-' + observed, name: 'fixture_observe', arguments: {} },
                      ],
                    },
                  };

                assert.equal(
                  await fs.readFile(path.join(request.workspace, 'result.txt'), 'utf8'),
                  'Finished through the common tool loop\n',
                );
                return {
                  model: 'fixture',
                  finish: 'stop',
                  message: { role: 'assistant', content: 'The requested file is ready.\n\n## Verification\n\n| Check | Result |\n| --- | --- |\n| Tests | Passed |\n\n```txt\n<literal>\n```' },
                  usage: { inputTokens: 20, outputTokens: 10 },
                };
              },
            };
          },
        },
      ],
    });
    t.after(() => app.close());
    app.tools.register({
      effect: 'read',
      definition: { name: 'fixture_observe', description: 'Observe fixture state', parameters: {} },
      async execute() {
        return { content: 'Fixture observed' };
      },
    });
    const model = await app.modelConfigurations.save({
      configuration: { name: 'Fixture model', transport: 'fixture', model: 'fixture' },
    });
    assert.equal(model.ok, true);
    const api = await startApiServer({
      application: app,
      token: 'test-ui-token',
      port: 0,
    });
    t.after(() => api.close());
    const vite = await createServer({
      cacheDir: path.join(directory, 'vite-cache'),
      server: { host: '127.0.0.1', port: await localPort(), open: false },
      plugins: [
        {
          name: 'feature-client-test-entry',
          configureServer(server) {
            server.middlewares.use(async (request, response, next) => {
              if (request.url?.split('?')[0] !== '/__features.html')
                return next();

              try {
                const html = await server.transformIndexHtml(
                  '/__features.html',
                  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
          import '@mantine/core/styles.css'; import '/src/styles.css'; import '/src/styles/features.css';
          import React from 'react'; import {createRoot} from 'react-dom/client'; import {Application} from '/src/app/index.ts';
          import {AppearanceProvider} from '/src/shared/theme/index.ts'; import {ApplicationProvider} from '/src/shared/api/index.ts';
          createRoot(document.getElementById('root')).render(React.createElement(AppearanceProvider,null,React.createElement(ApplicationProvider,{url:'ws://127.0.0.1:${api.port}'},React.createElement(Application))));
        </script></body></html>`,
                );
                response.setHeader('Content-Type', 'text/html');
                response.end(html);
              } catch (error) {
                next(error);
              }
            });
          },
        },
      ],
    });
    t.after(() => vite.close());
    await vite.listen();
    const address = vite.httpServer!.address();
    assert.ok(address && typeof address !== 'string');
    const browser = await chromium.launch({
      headless: true,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/__features.html#buro-token=test-ui-token`);
    await page
      .locator('main')
      .getByRole('button', {
        name: 'Connect project',
        exact: true,
      })
      .click();
    await page.getByRole('textbox', {
      name: 'Project directory',
      exact: true,
    }).fill(root);
    await page
      .getByRole('dialog')
      .getByRole('button', {
        name: 'Connect project',
        exact: true,
      })
      .click();
    await page.locator('.sidebar').getByRole('button', {
      name: 'Goals',
      exact: true,
    }).click();
    await page.getByRole('button', {
      name: 'New goal',
      exact: true,
    }).click();
    await page
      .getByRole('textbox', {
        name: 'What should we achieve?',
        exact: true,
      })
      .fill('Create a result file');
    await page
      .getByRole('textbox', {
        name: 'Context and expected result',
        exact: true,
      })
      .fill('Write result.txt with the requested text');
    await page.getByRole('button', {
      name: 'Save and start',
      exact: true,
    }).click();
    await expect.poll(async () => (await app.runs.list())[0]?.id, {
      timeout: 15000,
    }).toBeTruthy();
    const activeRun = (await app.runs.list())[0];
    const finishedRun = await app.runs.wait({
      id: activeRun.id,
    });
    assert.equal(finishedRun?.status, 'completed', finishedRun?.error);
    await expect(page.getByRole('button', {
      name: 'Stop',
      exact: true,
    })).toHaveCount(0);
    await expect(
      page.getByText('The requested file is ready.', {
        exact: true,
      }).first(),
    ).toBeVisible();
    const renderedResult = page.locator('.feature-markdown').first();
    await expect(renderedResult.getByRole('heading', {
      name: 'Verification',
      exact: true,
    })).toBeVisible();
    await expect(renderedResult.getByRole('cell', {
      name: 'Passed',
      exact: true,
    })).toBeVisible();
    await expect(renderedResult.locator('pre code')).toHaveText('<literal>\n');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { (window as Window & { copied?: string }).copied = text; } },
    }));
    await renderedResult.getByRole('button', {
      name: 'Copy code',
      exact: true,
    }).click();
    assert.equal(await page.evaluate(() => (window as Window & { copied?: string }).copied), '<literal>\n');
    const resultPanel = page.getByRole('tabpanel', {
      name: 'Result',
      exact: true,
    });
    await resultPanel.getByRole('button', {
      name: 'Source',
      exact: true,
    }).click();
    await expect(resultPanel.locator('.feature-markdown-source code')).toHaveText(finishedRun.result!);
    await resultPanel.getByRole('button', {
      name: 'Copy source',
      exact: true,
    }).click();
    assert.equal(await page.evaluate(() => (window as Window & { copied?: string }).copied), finishedRun.result);
    await resultPanel.getByRole('button', {
      name: 'Markdown',
      exact: true,
    }).click();
    await expect(renderedResult.getByRole('heading', {
      name: 'Verification',
      exact: true,
    })).toBeVisible();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('Clipboard unavailable'); } },
    }));
    await renderedResult.getByRole('button', {
      name: 'Copy code',
      exact: true,
    }).click();
    await expect(renderedResult.getByRole('status')).toHaveText('Text selected. Copy with your keyboard.');
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '<literal>');
    assert.equal(await page.evaluate(() => window.getSelection()?.getRangeAt(0).cloneContents().textContent), '<literal>\n');

    await page.getByText('Run details', {
      exact: true,
    }).click();
    await expect(page.locator('.feature-run-details').getByText('Reported tokens', {
      exact: false,
    })).toBeVisible();
    await page.getByRole('tab', {
      name: 'Work checkpoints',
      exact: true,
    }).click();
    const checkpoints = page.getByRole('tabpanel', {
      name: 'Work checkpoints',
      exact: true,
    });
    await expect(checkpoints.getByText('Does the result file contain the requested text?', {
      exact: true,
    })).toBeVisible();
    await expect(checkpoints.getByText('Confirm the file content before reporting completion.', {
      exact: true,
    })).toBeVisible();
    const completedRun = (await app.runs.list())[0];
    const helper = await app.sessions.create({
      runId: completedRun.id,
      parentId: completedRun.sessionId,
    });
    await app.workState.update({
      sessionId: helper.sessionId,
      expectedRevision: 0,
      summary: 'A collaborator confirmed the result independently.',
      openQuestions: [],
      evidence: ['Independent fixture observation'],
    });
    await expect(checkpoints.getByText('A collaborator confirmed the result independently.', {
      exact: true,
    })).toBeVisible();
    await page.getByRole('tab', {
      name: 'Conversations',
      exact: true,
    }).click();
    // Reopening starts with the recent page; an already open view retains its earlier messages.
    await page.getByRole('button', {
      name: 'All runs',
      exact: true,
    }).click();
    await page.getByRole('button', {
      name: 'Open',
      exact: true,
    }).click();
    await page.getByRole('tab', {
      name: 'Conversations',
      exact: true,
    }).click();
    await expect(
      page.getByRole('button', {
        name: 'Load earlier messages',
        exact: true,
      }),
    ).toBeVisible();
    const originalTask = page
      .locator('pre.feature-pre')
      .filter({
        hasText: 'Write result.txt with the requested text',
      });
    await expect(originalTask).toHaveCount(0);
    await page.getByRole('button', {
      name: 'Load earlier messages',
      exact: true,
    }).click();
    await expect(originalTask).toHaveCount(1);
    await expect(
      page.getByRole('button', {
        name: 'Load earlier messages',
        exact: true,
      }),
    ).toHaveCount(0);
    await assert.rejects(fs.access(path.join(root, 'result.txt')));
    await page.getByRole('tab', {
      name: 'Checks',
      exact: true,
    }).click();
    await expect(page.getByText('Verification commands', {
      exact: true,
    })).toBeVisible();
    await expect(page.locator('.feature-command-result').getByText('node --version', {
      exact: true,
    })).toBeVisible();
    await expect(page.getByText('Saved observations', {
      exact: true,
    })).toBeVisible();
    await expect(page.getByText('Recorded when this attempt stopped. Check results may be stale after later changes.', {
      exact: true,
    })).toBeVisible();
    await page.getByRole('tab', {
      name: 'Changes',
      exact: true,
    }).click();
    const changedFile = page.getByRole('group', {
      name: 'result.txt',
      exact: true,
    });
    await expect(changedFile.getByText('result.txt', {
      exact: true,
    })).toBeVisible();
    await expect(changedFile.getByText('Added', {
      exact: true,
    })).toBeVisible();
    await page.getByRole('button', {
      name: 'Apply changes to project',
      exact: true,
    }).click();
    await expect
      .poll(() => fs.readFile(path.join(root, 'result.txt'), 'utf8').catch(() => ''))
      .toBe('Finished through the common tool loop\n');
    await page.locator('.sidebar').getByRole('button', {
      name: 'Models',
      exact: true,
    }).click();
    await expect(page.getByText('Fixture model', {
      exact: true,
    })).toBeVisible();
    await fs.mkdir('artifacts/architecture-refactor', {
      recursive: true,
    });
    await page.screenshot({
      path: 'artifacts/architecture-refactor/models-desktop.png',
    });
    await app.modelConfigurations.save({
      configuration: { id: 'native', name: 'Native metadata fixture', transport: 'codex', model: 'fixture' },
    });
    const nativeBackend = app.models.get({
      id: 'native',
    })!.backend;
    await page.locator('.mantine-Paper-root').filter({
      has: page.getByText('Native metadata fixture', {
        exact: true,
      }),
    }).getByRole('button', {
      name: 'Edit',
      exact: true,
    }).click();
    await page.getByLabel('Name', {
      exact: true,
    }).fill('Renamed native fixture');
    await page.getByRole('button', {
      name: 'Advanced settings',
      exact: true,
    }).click();
    await expect(page.getByLabel('Reuse native process', {
      exact: true,
    })).toBeChecked();
    await expect(page.getByLabel('Reuse native conversation', {
      exact: true,
    })).not.toBeChecked();
    await page.getByRole('dialog').getByRole('button', {
      name: 'Save',
      exact: true,
    }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.equal(app.models.get({
      id: 'native',
    })!.backend, nativeBackend);
    await expect(page.getByText('Renamed native fixture', {
      exact: true,
    })).toBeVisible();
    await page.locator('.sidebar').getByRole('button', {
      name: 'Settings',
      exact: true,
    }).click();
    await page.getByLabel('Automatically review and correct runs', {
      exact: true,
    }).check();
    await expect(page.getByLabel('Reviewer name', {
      exact: true,
    })).toHaveCount(1);
    await page.getByLabel('Reviewer name', {
      exact: true,
    }).first().fill('Independent quality');
    await page.getByLabel('Maximum review rounds', {
      exact: true,
    }).fill('2');
    await page.getByLabel('Inspection turns per reviewer', {
      exact: true,
    }).fill('3');
    await page.getByLabel('Report turns per reviewer', {
      exact: true,
    }).fill('2');
    await page.getByRole('button', {
      name: 'Save review settings',
      exact: true,
    }).click();
    await expect.poll(async () => (await app.settings.get()).review?.enabled).toBe(true);
    assert.equal((await app.settings.get()).review?.participants?.[0].name, 'Independent quality');
    assert.equal((await app.settings.get()).review?.maxInspectionTurns, 3);
    assert.equal((await app.settings.get()).review?.maxReportTurns, 2);
    await page.screenshot({
      path: 'artifacts/architecture-refactor/review-settings-desktop.png',
      fullPage: true,
    });
    await page.locator('.sidebar').getByRole('button', {
      name: 'Goals',
      exact: true,
    }).click();
    await page.getByRole('button', {
      name: 'Run options',
      exact: true,
    }).click();
    await page.getByRole('textbox', {
      name: 'Automatic team review',
      exact: true,
    }).click();
    await page.getByRole('option', {
      name: 'Enabled',
      exact: true,
    }).click();
    const previousReviewRuns = new Set((await app.runs.list()).map((run) => run.id));
    await page.getByRole('button', {
      name: 'Start run',
      exact: true,
    }).click();
    let reviewedRunId: string | undefined;
    await expect.poll(async () => {
      reviewedRunId = (await app.runs.list()).find((run) => !previousReviewRuns.has(run.id))?.id;
      return reviewedRunId;
    }).toBeTruthy();
    const reviewedRun = await app.runs.wait({
      id: reviewedRunId!,
    });
    assert.equal(reviewedRun?.review?.status, 'completed', JSON.stringify(reviewedRun?.review));
    await page.getByRole('tab', {
      name: 'Automatic review',
      exact: true,
    }).click();
    await expect(page.getByText('Review completed', {
      exact: true,
    }).first()).toBeVisible();
    await expect(page.getByText('Independent quality', {
      exact: true,
    })).toBeVisible();
    await expect(page.getByRole('button', {
      name: 'Open review conversation',
      exact: true,
    })).toHaveCount(1);
    await page.setViewportSize({
      width: 390,
      height: 844,
    });
    await page.getByRole('button', {
      name: 'Navigation',
      exact: true,
    }).click();
    await expect(
      page.getByRole('dialog').getByRole('button', {
        name: 'Agents',
        exact: true,
      }),
    ).toBeVisible();
    assert.deepEqual(errors, []);
  },
);
