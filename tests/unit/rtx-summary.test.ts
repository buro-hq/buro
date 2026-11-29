import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRtx } from '../../tooling/research/summarize-rtx.mjs';

test('RTX evidence omits private diagnostics and distinguishes unknown usage from a measured zero', () => {
  const secret = 'PRIVATE_RTX_EXECUTION';
  const result = summarizeRtx({
    privateEndpoint: secret,
    controls: [{ name: 'fixed', passed: true, stdout: secret }],
    preflight: { toolCallPassed: true, gpuResident: true, cancellation: { passed: true, code: 'MODEL_ABORTED', rawError: secret }, loadedAfterProbe: [{ name: 'fixture', size_vram: 1024, context_length: 32768, command: secret }] },
    cases: [],
    requests: [
      { sequence: 1, label: 'cancelled', status: 'failed', requestId: secret, errorBody: secret },
      { sequence: 2, label: 'completed', status: 'completed', usage: { inputTokens: 0, outputTokens: 0 }, timing: { outputSeconds: 1 }, privateContinuation: secret },
      { sequence: 3, label: 'interrupted', status: 'reserved', requestId: secret },
    ],
    limitations: [],
  });
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(result.observedRequests, 3);
  assert.equal(result.unknownUsageRequests, 2);
  assert.equal(result.incompleteRequests, 1);
  assert.equal(result.requests[1].decodeTokensPerSecond, 0);
  assert.equal(result.requests[0].decodeTokensPerSecond, undefined);
  assert.equal(result.preflight.loadedAfterProbe[0].size_vram, 1024);
});
