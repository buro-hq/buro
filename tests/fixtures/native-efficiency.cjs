const fs = require('node:fs');
const lines = require('node:readline').createInterface({
  input: process.stdin,
});
const trace = process.argv[2];
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const turns = new Map();
lines.on('line', (line) => {
  const message = JSON.parse(line);
  fs.appendFileSync(trace, JSON.stringify({
    pid: process.pid,
    method: message.method,
    input: message.params?.input,
    threadId: message.params?.threadId,
  }) + '\n');
  if (message.method === 'initialize')
    send({
      id: message.id,
      result: {},
    });

  if (message.method === 'thread/start') {
    const id = 'thread-' + turns.size;
    turns.set(id, 0);
    send({
      id: message.id,
      result: { thread: { id }, activePermissionProfile: { id: 'buro_tool_host' } },
    });
  }

  if (message.method === 'turn/start') {
    const threadId = message.params.threadId;
    const count = turns.get(threadId) + 1;
    turns.set(threadId, count);
    send({
      id: message.id,
      result: { turn: { id: 'turn-' + count } },
    });
    if (process.argv.includes('--hold'))
      return;

    send({
      method: 'thread/tokenUsage/updated',
      params: { threadId, tokenUsage: { total: { inputTokens: count * 100, cachedInputTokens: count * 80, cacheWriteInputTokens: 0, outputTokens: count * 10 } } },
    });
    send({
      method: 'item/completed',
      params: { threadId, item: { type: 'agentMessage', text: 'Done' } },
    });
    send({
      method: 'turn/completed',
      params: { threadId, turn: { status: 'completed' } },
    });
  }
});
