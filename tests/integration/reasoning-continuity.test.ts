import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../modules/application/create-application.ts';
import { modelTransports } from '../../modules/models/transports.ts';

for (const mode of ['reasoning', 'tool-proposal', 'visible-answer'])
  test(`Ollama truncated ${mode} preserves the appropriate turn boundary without dispatching partial tools`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-reasoning-continuity-'));
    let dispatched = 0;
    let requests = 0;
    const app = await createApplication({
      directory,
      transports: modelTransports({
        fetch: async (_url, options) => {
          requests++;
          const wire = JSON.parse(String(options?.body));
          const lastUser = wire.messages.findLastIndex((message: { role: string }) => message.role === 'user');
          // Gemma/Qwen render thinking only after the final user turn. Model that boundary.
          const renderedThinking = wire.messages.slice(lastUser + 1).map((message: { thinking?: string }) => message.thinking ?? '').join('');
          const reasoned = ['PRIVATE_FRAGMENT_0', 'PRIVATE_FRAGMENT_1'].every((part) => renderedThinking.includes(part));
          const complete = mode === 'reasoning' ? reasoned : requests > 1;
          if (mode !== 'reasoning' && requests > 1) {
            assert.equal(wire.messages.at(-1).role, 'user');
            if (mode === 'tool-proposal')
              assert.ok(wire.messages.some((message: { role: string; content: string }) => message.role === 'tool' && message.content.includes('not executed')));
          }

          return new Response(JSON.stringify({
            model: 'fixture',
            done: true,
            done_reason: complete ? 'stop' : 'length',
            message: complete
              ? { role: 'assistant', content: 'Finished with preserved reasoning.' }
              : {
                  role: 'assistant',
                  content: mode === 'visible-answer' ? 'A partial visible answer' : '',
                  thinking: renderedThinking.includes('PRIVATE_FRAGMENT_0') ? 'PRIVATE_FRAGMENT_1' : 'PRIVATE_FRAGMENT_0',
                  ...(mode === 'tool-proposal' ? { tool_calls: [{ function: { name: 'marker', arguments: {} } }] } : {}),
                },
            prompt_eval_count: 32,
            eval_count: 16,
          }) + '\n');
        },
      }),
    });
    t.after(async () => {
      await app.close();
      await fs.rm(directory, {
        recursive: true,
        force: true,
      });
    });
    app.tools.register({
      effect: 'write',
      definition: { name: 'marker', description: 'Record a fixture side effect.', parameters: {} },
      async execute() {
        dispatched++;
        return { content: 'Recorded' };
      },
    });
    const saved = await app.modelConfigurations.save({
      configuration: { id: 'local', name: 'Fixture', transport: 'ollama', endpoint: 'http://127.0.0.1:11434', model: 'fixture', local: true, thinking: true, retries: 0, contextTokens: 8192, outputTokens: 64 },
      default: true,
    });
    assert.equal(saved.ok, true);
    const session = await app.sessions.create();
    const result = await app.sessions.run({
      sessionId: session.sessionId,
      input: 'Complete the fixture task.',
      workspace: directory,
      tools: ['marker'],
      maxRequests: 3,
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.text, 'Finished with preserved reasoning.');
    assert.equal(dispatched, 0);
    assert.equal(requests, mode === 'reasoning' ? 3 : 2);
    assert.equal(JSON.stringify(await app.sessions.history({
      sessionId: session.sessionId,
    })).includes('PRIVATE_FRAGMENT_'), false);
  });
