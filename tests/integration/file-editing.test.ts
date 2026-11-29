import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../modules/application/create-application.ts';

for (const newline of ['\n', '\r\n'])
  test(`file read fragments retain exact editable whitespace with ${JSON.stringify(newline)}`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-file-editing-'));
    const workspace = path.join(directory, 'workspace');
    await fs.mkdir(workspace);
    const source = ['// Preserve this comment.', 'export function value() {', '  return 1;', '}', ''].join(newline);
    await fs.writeFile(path.join(workspace, 'value.mjs'), source);
    const app = await createApplication({
      directory: path.join(directory, 'data'),
    });
    t.after(async () => {
      await app.close();
      await fs.rm(directory, {
        recursive: true,
        force: true,
      });
    });
    const context = { sessionId: 'fixture', workspace, signal: new AbortController().signal };
    const read = await app.tools.execute({
      name: 'read_file',
      arguments: { path: 'value.mjs', line: 2, count: 2 },
      context,
    });
    assert.equal(read.isError, false, read.content);
    const fragment = JSON.parse(read.content);
    const edit = await app.tools.execute({
      name: 'edit_file',
      arguments: { path: 'value.mjs', find: fragment.content, replace: fragment.content.replace('return 1;', 'return 2;') },
      context,
    });
    assert.equal(edit.isError, false, edit.content);
    assert.equal(fragment.line, 2);
    assert.equal(fragment.content, source.split('\n').slice(1, 3).join('\n'));
    const expected = source.replace('return 1;', 'return 2;');
    assert.equal(await fs.readFile(path.join(workspace, 'value.mjs'), 'utf8'), expected);
    const complete = await app.tools.execute({
      name: 'read_file',
      arguments: { path: 'value.mjs' },
      context,
    });
    assert.equal(JSON.parse(complete.content).content, expected);
  });
