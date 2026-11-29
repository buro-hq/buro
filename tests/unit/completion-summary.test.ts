import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCompletion } from '../../tooling/research/summarize-completion.mjs';

test('public completion evidence retains failed and unmatched cases without private execution records', () => {
  const secret = 'PRIVATE_EXECUTION_MARKER';
  const plan = ['baseline', 'candidate'].map((arm) => ({
    label: 'fixture-solo-' + arm,
    fixtureId: 'fixture',
    mode: 'solo',
    arm,
  }));
  const usage = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0 };
  const summary = summarizeCompletion({
    apiKey: secret,
    plan,
    baselines: [],
    limitations: [],
    pricing: { estimateRates: { inputPerMillion: 1, outputPerMillion: 2 } },
    requests: [{ label: plan[0].label, usage, status: 'completed', rawResponse: secret }],
    cases: [{
      ...plan[0],
      status: 'failed',
      error: secret,
      passed: false,
      filesPassed: true,
      allowedFilesOnly: true,
      qa: { types: { passed: true, stderr: secret }, lint: { passed: false } },
      physicalRequests: 1,
      ledger: { usage, estimatedCost: 0.00012, unknownAttempts: 0, partial: false },
      analysis: {
        sessions: [{ role: 'main', status: 'failed', attempts: 1, toolCounts: { read_file: 1 }, id: secret, prompt: secret, repeatedTaskInUserMessage: true }],
        timeline: [{ event: 'model.completed', finish: 'length', raw: secret }],
        directCollaborators: 0,
        nestedCollaborators: 0,
        identicalReadRepeats: 0,
        crossSessionReadRepeats: 0,
        duplicateReadBytes: 0,
        handoffs: [],
      },
    }],
  });
  assert.equal(JSON.stringify(summary).includes(secret), false);
  assert.equal(JSON.stringify(summary).includes('repeatedTaskInUserMessage'), false);
  assert.equal(summary.cases.length, 1);
  assert.equal(summary.cases[0].failureKind, 'other');
  assert.equal(summary.cases[0].diagnostics.finishes.length, 1);
  assert.equal(summary.pairs[0].complete, false);
  assert.deepEqual(summary.groups.map((group) => [group.planned, group.observed, group.passed]), [[1, 1, 0], [1, 0, 0]]);
  assert.equal(summary.groups[0].knownEstimateUsd, 0.00012);
});
