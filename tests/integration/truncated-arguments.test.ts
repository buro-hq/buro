import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../modules/application/create-application.ts';
import { modelTransports } from '../../modules/models/transports.ts';

for (const transport of ['ollama', 'openai-compatible', 'deepseek'])
  for (const truncated of [true, false])
    test(`${transport}: ${truncated ? 'truncated arguments recover before a later complete call' : 'malformed terminal arguments fail'} without partial effects`, async (t) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-truncated-arguments-'));
      let requests = 0;
      const effects: unknown[] = [];
      const app = await createApplication({
        directory,
        transports: modelTransports({
          fetch: async (_url, options) => {
            requests++;
            const wire = JSON.parse(String(options?.body));
            if (requests === 2)
              assert.ok(wire.messages.some((message: { role: string; content: string }) => message.role === 'tool' && message.content.includes('not executed')));

            const args = requests === 1 ? '{"path":"unfinished' : '{"path":"complete"}';
            const finished = requests === 3;
            if (transport === 'ollama')
              return new Response(JSON.stringify({
                model: 'fixture',
                done: true,
                done_reason: requests === 1 && truncated ? 'length' : 'stop',
                message: finished ? { content: 'Done' } : { content: '', tool_calls: [{ function: { name: 'marker', arguments: args } }] },
                prompt_eval_count: 40,

                eval_count: 10,
              }) + '\n');

            return new Response('data: ' + JSON.stringify({
              model: 'fixture',

              usage: { prompt_tokens: 40, completion_tokens: 10 },
              choices: [{ index: 0, finish_reason: requests === 1 && truncated ? 'length' : finished ? 'stop' : 'tool_calls', delta: finished ? { content: 'Done' } : { tool_calls: [{ index: 0, id: 'call-' + requests, function: { name: 'marker', arguments: args } }] } }],
            }) + '\n\ndata: [DONE]\n\n');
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
        definition: { name: 'marker', description: 'Record a complete call.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
        async execute(input) {
          effects.push(input.arguments);
          return { content: 'Recorded' };
        },
      });
      const saved = await app.modelConfigurations.save({
        configuration: { id: 'fixture', name: 'Fixture', transport, endpoint: 'http://127.0.0.1:11434/v1/', model: 'fixture', local: true, thinking: true, retries: 0, contextTokens: 8192, outputTokens: 64 },
        apiKey: 'fixture-key',
        default: true,
      });
      assert.equal(saved.ok, true);
      const session = await app.sessions.create({
        runId: 'fixture-run',
      });
      const result = await app.sessions.run({
        sessionId: session.sessionId,
        workspace: directory,
        input: 'Record once.',
        tools: ['marker'],
        maxRequests: 3,
      });
      assert.equal(result.ok, truncated, result.error);
      assert.equal(requests, truncated ? 3 : 1);
      assert.deepEqual(effects, truncated ? [{ path: 'complete' }] : []);
      if (!truncated)
        assert.equal(result.errorCode, 'MODEL_INVALID_RESPONSE');

      const metering = await app.usage.list({
        runId: 'fixture-run',
      });
      assert.equal(metering.reduce((sum, attempt) => sum + (attempt.usage?.outputTokens ?? 0), 0), requests * 10);
    });
