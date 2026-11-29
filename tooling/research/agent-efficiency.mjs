import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { OpenAICompatibleProvider } from '../../agent/providers/openai-compatible.ts';
import { DeepSeekProvider } from '../../agent/providers/deepseek.ts';
import { OllamaProvider } from '../../agent/providers/ollama.ts';
import { CodexBackend } from '../../modules/engines/codex-backend.ts';
import { modelTransports } from '../../modules/models/transports.ts';
import { conversationContext } from '../../modules/sessions/context.ts';

/** Runs local serialization and protocol fixtures, never a real model or native Codex process. */
const root = fileURLToPath(new URL('../../', import.meta.url));
const output = path.resolve(process.argv[2] ?? path.join(root, 'artifacts/agent-efficiency-research-2026-11-28'));
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-efficiency-'));
await fs.mkdir(output, {
  recursive: true,
});
const unexpectedFetch = globalThis.fetch;
globalThis.fetch = () => {
  throw new Error('This research runner must not contact a model endpoint.');
};
const request = (messages) => ({
  sessionId: 'fixture-session',
  workspace: scratch,
  executeTool: async () => { throw new Error('No tool effect is allowed.'); },
  requestId: 'fixture-request',
  model: 'fixture-model',
  messages,
  tools: [],
  schema: undefined,
  maxOutputTokens: 1024,
  contextTokens: 8192,
  signal: AbortSignal.timeout(5000),
  onProgress() {},
});
const samples = [{ role: 'system', content: 'Shared policy' }, { role: 'user', content: 'Inspect the fixture' }];
const frame = (usage) => new Response(
  'data: ' + JSON.stringify({
    model: 'fixture-model',
    choices: [{ index: 0, delta: { content: 'Done' }, finish_reason: 'stop' }],
    usage,
  }) + '\n\ndata: [DONE]\n\n',
);
const longestPrefix = (a, b) => {
  let count = 0;
  while (count < Math.min(a.length, b.length) && a[count] === b[count])
    count++;

  return count;
};
const payloads = {};
const providers = {};
const transports = {};
try {
  for (const kind of ['openai-compatible', 'deepseek', 'ollama']) {
    const options = {
      id: kind,
      revision: 'fixture-revision',
      local: true,
      endpoint: 'http://127.0.0.1:1',
      apiKey: () => 'fixture-key',
      fetch: async (_url, input) => {
        payloads[kind] = JSON.parse(input.body);
        if (kind === 'ollama')
          return new Response(JSON.stringify({
            model: 'fixture-model',
            message: { role: 'assistant', content: 'Done' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 1000,
            prompt_eval_cached_count: 800,
            eval_count: 10,
            load_duration: 1000000,
            prompt_eval_duration: 2000000,
            eval_duration: 3000000,
          }) + '\n');

        return frame(kind === 'deepseek'
          ? { prompt_tokens: 1000, completion_tokens: 10, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 }
          : { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 800 } });
      },
    };
    const provider = kind === 'ollama'
      ? new OllamaProvider(options)
      : kind === 'deepseek'
        ? new DeepSeekProvider(options)
        : new OpenAICompatibleProvider(options);
    const response = await provider.complete(request(samples));
    transports[kind] = provider;
    assert.equal(response.usage.inputTokens, 1000);
    providers[kind] = {
      suppliedCachedInputTokens: 800,
      normalizedUsage: response.usage,
      cachedCounterPreserved: response.usage.cachedInputTokens === 800,
      suppliedTiming: response.timing,
      requestFields: Object.keys(payloads[kind]),
      modelCachePolicy: 'Not measured by a mock response',
    };
  }

  const rpcLog = path.join(scratch, 'rpc.jsonl');
  const fixture = path.join(scratch, 'native.cjs');
  await fs.writeFile(fixture, `
const fs = require('node:fs');
const lines = require('node:readline').createInterface({input: process.stdin});
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
lines.on('line', line => {
  const message = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(rpcLog)}, JSON.stringify({pid:process.pid, method:message.method, ephemeral:message.params?.ephemeral}) + '\\n');
  if(message.method === 'initialize') send({id:message.id,result:{}});
  if(message.method === 'thread/start') send({id:message.id,result:{thread:{id:'fixture-thread'},activePermissionProfile:{id:'buro_tool_host'}}});
  if(message.method === 'turn/start') {
    send({id:message.id,result:{turn:{id:'fixture-turn'}}});
    send({method:'thread/tokenUsage/updated',params:{threadId:'fixture-thread',turnId:'fixture-turn',tokenUsage:{total:{inputTokens:1000,cachedInputTokens:800,cacheWriteInputTokens:100,outputTokens:10,reasoningOutputTokens:5,totalTokens:1010},last:{inputTokens:1000,cachedInputTokens:800,outputTokens:10,totalTokens:1010}}}});
    send({method:'item/completed',params:{threadId:'fixture-thread',item:{type:'agentMessage',text:'Done'}}});
    send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed'}}});
  }
});
`);
  const native = new CodexBackend({
    id: 'fixture-native',
    revision: 'fixture',
    executable: process.execPath,
    args: [fixture],
  });
  const nativeFirst = await native.complete(request(samples));
  await native.complete(request([...samples, { role: 'assistant', content: 'Done' }, { role: 'user', content: 'Follow up' }]));
  const rpc = (await fs.readFile(rpcLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  providers.codex = {
    suppliedCachedInputTokens: 800,
    suppliedCacheWriteInputTokens: 100,
    normalizedUsage: nativeFirst.usage,
    cachedCounterPreserved: nativeFirst.usage.cachedInputTokens === 800,
    controllerProcessesForTwoCalls: new Set(rpc.map((row) => row.pid)).size,
    threadStarts: rpc.filter((row) => row.method === 'thread/start').length,
    threadResumes: rpc.filter((row) => row.method === 'thread/resume').length,
    ephemeralStarts: rpc.filter((row) => row.method === 'thread/start' && row.ephemeral).length,
    realNativeInference: false,
  };

  const source = await fs.readFile(path.join(root, 'scripts/evaluate-model.ts'), 'utf8');
  const wrapperSource = source.slice(source.indexOf('class MeasuredBackend'), source.indexOf('\nconst oracle'));
  const Wrapper = new Function(stripTypeScriptTypes(wrapperSource) + '\nreturn MeasuredBackend;')();
  const wrapped = new Wrapper({
    backend: { id: 'fixture', revision: 'one', inputUsageScope: 'prompt' },
  });
  const instrumentation = { underlyingInputUsageScope: 'prompt', wrappedInputUsageScope: wrapped.inputUsageScope ?? null };

  let releaseRequests;
  const released = new Promise((resolve) => {
    releaseRequests = resolve;
  });
  let active = 0;
  let peak = 0;
  const factory = modelTransports({
    fetch: async () => {
      active++;
      peak = Math.max(peak, active);
      await released;
      active--;
      return new Response(JSON.stringify({
        model: 'fixture',
        done: true,
        done_reason: 'stop',
        message: { role: 'assistant', content: 'Done' },
      }) + '\n');
    },
  }).find((transport) => transport.id === 'ollama');
  const aliases = ['alias-a', 'alias-b'].map((id) => factory.create({
    configuration: {
      id,
      revision: 'one',
      name: id,
      model: 'same-model',
      transport: 'ollama',
      endpoint: 'http://127.0.0.1:1',
      capacity: 1,
      contextTokens: 8192,
      outputTokens: 1024,
      local: true,
    },
  }));
  const inFlight = aliases.map((backend) => backend.complete(request(samples)));
  await new Promise((resolve) => setTimeout(resolve, 0));
  releaseRequests();
  await Promise.all(inFlight);
  const concurrency = { connections: 2, capacityPerConnection: 1, sameEndpoint: true, sameModel: true, observedConcurrentMockDispatches: peak };

  const synthetic = {};
  for (const kind of ['openai-compatible', 'deepseek', 'ollama']) {
    const history = [{ role: 'system', content: 'Shared policy' }, { role: 'user', content: 'Keep the requested change and inspect exact file versions.' }];
    const variants = [0, 0.25, 0.5].map((headroom) => ({ headroom, view: [], previous: '', bytes: 0, prefixBreaks: 0, compactions: 0 }));
    for (let index = 0; index < 80; index++) {
      const exchange = [
        { role: 'assistant', content: '', toolCalls: [{ id: 'call-' + index, name: 'read_file', arguments: { path: 'fixture-' + index + '.ts' } }] },
        { role: 'tool', toolCallId: 'call-' + index, toolName: 'read_file', content: ('Observed file version ' + index + '\n').repeat(60) },
      ];
      history.push(...exchange);
      for (const variant of variants) {
        if (!variant.headroom)
          variant.view = conversationContext({
            messages: history,
            contextTokens: 8192,
            outputTokens: 2048,
          });
        else {
          variant.view = variant.view.length ? [...variant.view, ...exchange] : [...history];
          if (Buffer.byteLength(JSON.stringify(variant.view)) > (8192 - 2048) * 4) {
            variant.view = conversationContext({
              messages: variant.view,
              contextTokens: 2048 + Math.floor((8192 - 2048) * (1 - variant.headroom)),
              outputTokens: 2048,
            });
            variant.compactions++;
          }
        }

        const calls = new Set(variant.view.flatMap((message) => (message.toolCalls ?? []).map((call) => call.id)));
        for (const message of variant.view)
          if (message.role === 'tool')
            assert.ok(calls.has(message.toolCallId), 'Tool output must keep its call');

        assert.ok(variant.view.some((message) => message.content === history[1].content), 'Assignment must remain available');
        await transports[kind].complete(request(variant.view));
        const text = JSON.stringify(payloads[kind].messages);
        variant.bytes += Buffer.byteLength(text);
        if (variant.previous && longestPrefix(variant.previous, text) < 1000)
          variant.prefixBreaks++;

        variant.previous = text;
      }
    }
    synthetic[kind] = variants.map(({ headroom, bytes, prefixBreaks, compactions }) => ({ headroom, bytes, prefixBreaks, compactions }));
  }

  const localRuns = [];
  const archived = path.join(root, 'artifacts/model-evaluation');
  for (const entry of await fs.readdir(archived).catch(() => [])) {
    const report = await fs.readFile(path.join(archived, entry, 'report.json'), 'utf8').then((text) => JSON.parse(text)).catch(() => null);
    if (!report || !/^qwen|^flint|^deepseek-r1/.test(report.model?.requested ?? ''))
      continue;

    const timed = report.requests.filter((row) => !row.failed && row.timing);
    const sums = Object.fromEntries(['loadSeconds', 'inputSeconds', 'outputSeconds'].map((field) => [field, timed.reduce((sum, row) => sum + (row.timing[field] ?? 0), 0)]));
    localRuns.push({
      model: report.model.requested,
      scenario: report.scenario,
      wallSeconds: report.wallSeconds,
      requests: report.requests.length,
      timedRequests: timed.length,
      summedReportedTiming: sums,
      verification: report.verification,
      cacheHitRate: null,
    });
  }

  const readVersions = new Map();
  let readFileCalls = 0;
  let invalidCommandReadArguments = 0;
  let completedTools = 0;
  const flashChain = [];
  for (const attempt of ['attempt-6-final', 'attempt-7-completed']) {
    const archivedReport = path.join(root, 'artifacts/flash-validation-2026-11-26', attempt, 'raw-report.json');
    const report = await fs.readFile(archivedReport, 'utf8').then((text) => JSON.parse(text)).catch(() => null);
    if (!report)
      continue;

    flashChain.push({
      attempt,
      wallSeconds: report.wallSeconds,
      logicalRequests: report.requests.length,
      reportedCostAtArchivedRates: report.metrics.budget.total,
    });
    for (const event of report.activity) {
      if (event.type !== 'tool.completed')
        continue;

      completedTools++;
      const { call, result } = event.data;
      if (call.name === 'command_read' && !Object.hasOwn(call.arguments, 'command') && Object.hasOwn(call.arguments, 'path'))
        invalidCommandReadArguments++;

      if (call.name !== 'read_file')
        continue;

      readFileCalls++;
      const key = JSON.stringify([call.arguments.path, call.arguments.line ?? 1, call.arguments.count ?? null, createHash('sha256').update(result.content).digest('hex')]);
      const value = readVersions.get(key) ?? { calls: 0, outputBytes: Buffer.byteLength(result.content) };
      value.calls++;
      readVersions.set(key, value);
    }
  }
  const historicalFlashTools = {
    attemptsAvailable: flashChain.length,
    completedTools,
    readFileCalls,
    identicalRangeAndOutputRepeats: [...readVersions.values()].reduce((sum, value) => sum + value.calls - 1, 0),
    repeatedOutputBytes: [...readVersions.values()].reduce((sum, value) => sum + (value.calls - 1) * value.outputBytes, 0),
    invalidCommandReadArguments,
    flashChain,
  };

  const hashes = {};
  for (const file of ['modules/sessions/context.ts', 'modules/engines/codex-backend.ts', 'agent/providers/ollama.ts', 'agent/providers/openai-compatible.ts', 'scripts/evaluate-model.ts'])
    hashes[file] = createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex');

  const summary = { measuredOn: '2026-11-28', mode: 'offline fixtures and historical reports', realInferenceRequests: 0, sourceHashes: hashes, providers, instrumentation, concurrency, syntheticProjection: synthetic, localHistoricalRuns: localRuns, historicalFlashTools };
  await fs.writeFile(path.join(output, 'provider-audit.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({
    providers,
    instrumentation,
    concurrency,
    synthetic,
    historicalRuns: localRuns.length,
    output,
  }, null, 2));
} finally {
  globalThis.fetch = unexpectedFetch;
  await fs.rm(scratch, {
    recursive: true,
    force: true,
  });
}
