import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionMessage, WorkBudgetStatus } from '#shared/contracts';
import { progressNote } from '../../modules/sessions/progress.ts';
import { projectContext } from '../../modules/sessions/context.ts';

const exchange = (id: string, failed: boolean, command = 'npm test', name = 'extension_check'): SessionMessage[] => [
  { id: id + '-call', role: 'assistant', content: '', toolCalls: [{ id, name, arguments: { verificationId: id } }] },
  { id: id + '-result', role: 'tool', toolCallId: id, content: '{}', observation: { inputHash: id, resultHash: id, isError: failed, exitCode: failed ? 1 : 0, tree: id, command: { command, failed, exitCode: failed ? 1 : 0, verificationId: id } } },
];

test('a later observed success supersedes the same command failure across tools and preserves unrelated failures', () => {
  const history = [...exchange('failed', true), ...exchange('other', true, 'npm run lint'), ...exchange('fixed', false, 'npm test', 'verification_run')];
  const data = JSON.parse(progressNote(history, 10000).split('\n').slice(1).join('\n'));
  assert.equal(data.historicalFailures.length, 1);
  assert.equal(data.historicalFailures[0].tool, 'extension_check');
  assert.match(JSON.stringify(data.actions), /npm run lint/);
  assert.match(JSON.stringify(data.actions), /npm test/);
  assert.equal(history[1].observation!.isError, true, 'The saved failed observation remains intact.');
  const latest = JSON.parse(progressNote([...history, ...exchange('broken-again', true)], 10000).split('\n').slice(1).join('\n'));
  assert.equal(latest.historicalFailures.length, 2);
});

test('frozen budget evidence extends a stable request prefix without changing the system message or saved tool output', () => {
  const budget: WorkBudgetStatus = { limits: { maxRequests: 8 }, requests: 2, heldCost: 0, unknownCost: false };
  const history: SessionMessage[] = [{ id: 'policy', role: 'system', content: 'Policy' }, { id: 'assignment', role: 'user', content: 'Finish the task' }, ...exchange('first', false)];
  history.at(-1)!.observation!.budget = budget;
  const input = { id: 'view', revision: 'one', contextTokens: 8192, outputTokens: 1024, messages: history };
  const first = projectContext(input);
  assert.equal(first.messages[0].content, 'Policy');
  assert.match(first.messages.at(-1)!.content, /"remainingRequests":6/);
  assert.equal(history.at(-1)!.content, '{}');
  assert.equal(first.messages.some((message) => 'observation' in message), false);
  const extended = [...history, ...exchange('second', false)];
  extended.at(-1)!.observation!.budget = { ...budget, requests: 3 };
  const second = projectContext({
    ...input,
    messages: extended,
    previous: first.state,
  });
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages);
  assert.match(second.messages.at(-1)!.content, /"remainingRequests":5/);
  const long = [...extended];
  for (let index = 0; index < 30; index++)
    long.push({
      id: 'more-' + index,
      role: 'assistant',
      content: 'Saved text '.repeat(300),
    });
  long.push(...exchange('latest', false));
  long.at(-1)!.observation!.budget = { ...budget, requests: 4 };
  const compacted = projectContext({
    ...input,
    contextTokens: 2048,
    outputTokens: 512,
    messages: long,
  });
  assert.equal(compacted.compacted, true);
  assert.match(compacted.messages.at(-1)!.content, /"remainingRequests":4/);
  assert.ok(Buffer.byteLength(JSON.stringify(compacted.messages)) <= (2048 - 512) * 4);
  assert.deepEqual(projectContext({
    ...input,
    contextTokens: 2048,
    outputTokens: 512,
    messages: long,
    previous: JSON.parse(JSON.stringify(compacted.state)),
  }).messages, compacted.messages);
});
