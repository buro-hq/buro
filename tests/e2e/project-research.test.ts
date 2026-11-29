import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { startApiServer } from '../../modules/api/server.ts';
import { presetApplication } from '../fixtures/preset-application.ts';
import { localPort } from '../fixtures/local-port.ts';

test('project research is explicit and read-only, and reviewed notes become ordinary project materials', {
  timeout: 90000,
}, async (t) => {
  const f = await presetApplication(t);
  assert.equal((await f.app.runs.list()).length, 0);
  const api = await startApiServer({
    application: f.app,
    token: 'research-ui-test',
    port: 0,
  });
  t.after(() => api.close());
  const vite = await createServer({
    cacheDir: path.join(f.directory, 'vite-cache'),
    server: { host: '127.0.0.1', port: await localPort(), open: false },
    plugins: [{ name: 'research-ui-entry', configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url?.split('?')[0] !== '/__research.html')
          return next();

        try {
          const html = await server.transformIndexHtml('/__research.html', `<!doctype html><html><body><div id="root"></div><script type="module">
            import '@mantine/core/styles.css';import '/src/styles.css';import '/src/styles/features.css';
            import React from 'react';import {createRoot} from 'react-dom/client';import {Application} from '/src/app/index.ts';
            import {AppearanceProvider} from '/src/shared/theme/index.ts';import {ApplicationProvider} from '/src/shared/api/index.ts';
            createRoot(document.getElementById('root')).render(React.createElement(AppearanceProvider,null,React.createElement(ApplicationProvider,{url:'ws://127.0.0.1:${api.port}'},React.createElement(Application))));
          </script></body></html>`);
          response.setHeader('Content-Type', 'text/html');
          response.end(html);
        } catch (error) { next(error); }
      });
    } }],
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
    viewport: { width: 1440, height: 1100 },
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/__research.html#buro-token=research-ui-test`);
  await page.locator('.sidebar').getByRole('button', {
    name: 'Goals',
    exact: true,
  }).click();
  await page.getByRole('button', {
    name: 'Research project',
    exact: true,
  }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Maximum model attempts', {
    exact: true,
  })).toHaveValue('12');
  assert.equal((await f.app.runs.list()).length, 0);
  await dialog.getByLabel('Maximum model attempts', {
    exact: true,
  }).fill('6');
  await fs.mkdir('artifacts/ui', {
    recursive: true,
  });
  await page.screenshot({
    path: 'artifacts/ui/project-research.png',
    fullPage: true,
  });
  await dialog.getByRole('button', {
    name: 'Start research',
    exact: true,
  }).click();
  await expect(page.getByRole('button', {
    name: 'Save as project context',
    exact: true,
  })).toBeVisible();
  const run = (await f.app.runs.list())[0];
  assert.equal(run.options?.readOnly, true);
  assert.equal(run.options?.review?.enabled, false);
  assert.equal(run.options?.budget?.maxRequests, 6);
  assert.equal(await fs.readFile(path.join(f.root, 'README.md'), 'utf8'), 'Initial\n');
  await page.getByRole('button', {
    name: 'Save as project context',
    exact: true,
  }).click();
  const save = page.getByRole('dialog');
  const original = await save.getByLabel('Project notes', {
    exact: true,
  }).inputValue();
  assert.ok(original.includes(run.base));
  await save.getByLabel('Project notes', {
    exact: true,
  }).fill(original + '\nReviewed architecture notes.');
  await save.getByRole('button', {
    name: 'Save context',
    exact: true,
  }).click();
  await expect(page.getByRole('button', {
    name: 'Context saved',
    exact: true,
  })).toBeDisabled();
  const materials = await f.app.materials.list({
    projectId: run.projectId,
  });
  assert.equal(materials.length, 1);
  assert.equal(materials[0].taskId, undefined);
  assert.ok((await f.app.materials.read({
    id: materials[0].id,
  })).text?.includes('Reviewed architecture notes.'));
  const task = await f.app.tasks.create({
    projectId: run.projectId,
    title: 'Next goal',
    description: 'Use the saved project context.',
  });
  const next = await f.app.runs.start({
    taskId: task.id,
    options: { review: { enabled: false } },
  });
  await f.app.runs.wait({
    id: next.run!.id,
  });
  const history = await f.app.sessions.history({
    sessionId: next.run!.sessionId,
  });
  assert.ok(history.messages.some((message) => message.role === 'user' && message.content.includes(materials[0].id)));
  assert.deepEqual(errors, []);
});
