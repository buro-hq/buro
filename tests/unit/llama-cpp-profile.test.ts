import test from 'node:test';
import assert from 'node:assert/strict';
import { llamaCppTiming } from '../../tooling/research/llama-cpp-profile.mjs';

test('native SSE timing retains known counters without guessing missing values or retaining generated text', () => {
  const result = llamaCppTiming([
    'data: ' + JSON.stringify({
      choices: [{ delta: { reasoning_content: 'PRIVATE_REASONING' } }],
    }),
    'data: ' + JSON.stringify({
      timings: { cache_n: 20, prompt_n: 10, prompt_ms: 15, predicted_n: 100, predicted_ms: 5000, private: 'PRIVATE_TRACE' },
    }),
    'data: [DONE]',
  ].join('\n'));
  assert.deepEqual(result, {
    cache_n: 20,
    prompt_n: 10,
    prompt_ms: 15,
    predicted_n: 100,
    predicted_ms: 5000,
  });
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(llamaCppTiming('data: {"choices":[]}'), undefined);
  assert.equal(llamaCppTiming('data: {"timings":{"predicted_ms":-1}}'), undefined);
});
