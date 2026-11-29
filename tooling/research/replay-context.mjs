/** Offline reconstruction of the two archived Flash attempts; no model requests or tool effects. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { archivedRuntime } from './runtime.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const traceRoot = path.resolve(process.argv[2] ?? path.join(repo, 'artifacts/flash-validation-2026-11-26'));
const output = path.resolve(process.argv[3] ?? path.join(repo, 'artifacts/agent-efficiency-research-2026-11-28'));
await fs.mkdir(output, {
  recursive: true,
});
const require = createRequire(repo + '/package.json');
const { z } = require('zod');
const schema = z.toJSONSchema(z.object({
  summary: z.string(),
  findings: z.array(z.object({
    message: z.string().min(1),
    path: z.string().optional(),
    line: z.number().int().positive().optional(),
  })),
}));
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-cache-replay-'));
const firstReport = JSON.parse(await fs.readFile(path.join(traceRoot, 'attempt-6-final/raw-report.json')));
const runtime = await archivedRuntime({
  repo,
  revision: firstReport.runtimeRevision,
  directory: dir,
});
const { createApplication } = await import(pathToFileURL(path.join(runtime, 'modules/application/create-application.ts')).href);
const { conversationContext } = await import(pathToFileURL(path.join(runtime, 'modules/sessions/context.ts')).href);
const app = await createApplication({
  directory: path.join(dir, 'state'),
});
const db = new DatabaseSync(path.join(traceRoot, 'data/private/state.sqlite'), {
  readOnly: true,
});
const states = new Map(db.prepare("SELECT id,data FROM records WHERE namespace='model-continuations'").all().map((r) => [r.id, JSON.parse(r.data)]));
const size = (x) => Buffer.byteLength(JSON.stringify(x));
const hash = (x) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const wire = (messages) => messages.map((m) => ({ role: m.role, content: m.content, ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}), ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}), ...(typeof m.continuation?.reasoningContent === 'string' ? { reasoning_content: m.continuation.reasoningContent } : {}) }));
const prefix = (a, b) => {
  let i = 0;
  const end = Math.min(a.length, b.length);
  while (i < end && a[i] === b[i])
    i++;
  return i;
};
const results = [];
const experiments = [];
try {
  for (const attempt of ['attempt-6-final', 'attempt-7-completed']) {
    const report = JSON.parse(await fs.readFile(path.join(traceRoot, attempt, 'raw-report.json')));
    for (const session of report.sessions) {
      const requests = report.requests.filter((r) => r.sessionId === session.id);
      const transcript = report.transcripts[session.id];
      const responses = transcript.flatMap((m, i) => m.role === 'assistant' ? [i] : []).slice(-requests.length);
      let density = 0.25;
      let lastUser = -1;
      let prev = '';
      let prevTools = '';
      let prevSystem = '';
      const variants = [0.25, 0.5].map((headroom) => ({ headroom, view: [], seen: 0, prev: '', compactions: 0, bytes: 0, earlyBreaks: 0, sharedChars: 0, chars: 0 }));
      for (let j = 0; j < requests.length; j++) {
        const r = requests[j];
        const idx = responses[j];
        const history = transcript.slice(0, idx).map((m) => {
          const state = states.get(session.id + ':' + m.id);
          return state ? { ...m, continuation: state.continuation } : m;
        });
        const currentUser = history.findLastIndex((m) => m.role === 'user');
        const reset = currentUser !== lastUser;
        if (reset)
          density = 0.25;

        lastUser = currentUser;
        const defs = r.structuredReport
          ? []
          : app.tools.definitions({
              readOnly: session.access?.readOnly,
              names: session.access?.tools,
            });
        const outputSchema = r.structuredReport ? schema : undefined;
        const overhead = size({
          tools: defs,
          schema: outputSchema,
        });
        const projected = conversationContext({
          messages: history,
          contextTokens: report.contextTokens,
          outputTokens: report.outputTokens,
          overheadTokens: Math.ceil(overhead * density),
          tokensPerByte: density,
        });
        const wm = wire(projected);
        if (outputSchema)
          wm.push({
            role: 'user',
            content: 'Return JSON matching this schema:\n' + JSON.stringify(outputSchema),
          });

        const text = JSON.stringify(wm);
        const toolHash = hash(defs);
        const systemHash = hash(wm.filter((m) => m.role === 'system'));
        const input = r.usage?.inputTokens ?? 0;
        const cached = r.usage?.cachedInputTokens ?? 0;
        const exact = text.length === r.wireSettings.messageCharacters && wm.length === r.wireSettings.messages;
        let whole = 0;
        const previous = prev ? JSON.parse(prev) : [];
        while (whole < Math.min(previous.length, wm.length) && JSON.stringify(previous[whole]) === JSON.stringify(wm[whole]))
          whole++;
        const compacted = projected.filter((m) => m.role === 'tool' && m.content.includes('[Large tool output omitted from this request.')).length;
        const row = { attempt, sessionId: session.id, connection: r.connectionId, index: j, stage: r.stage, exact, recordedChars: r.wireSettings.messageCharacters, replayedChars: text.length, wireBytes: Buffer.byteLength(text), recordedMessages: r.wireSettings.messages, replayedMessages: wm.length, historyMessages: history.length, projectedMessages: projected.length, omitted: history.length - projected.length, compacted, density, reset, input, cached, cachePct: input ? cached / input : 0, sharedPrefixChars: prev ? prefix(prev, text) : null, sharedWholeMessages: whole, toolsChanged: prevTools && toolHash !== prevTools, systemChanged: prevSystem && systemHash !== prevSystem, reasoningChars: wm.reduce((a, m) => a + (m.reasoning_content?.length ?? 0), 0), nextRole: wm[whole]?.role, nextTool: wm[whole]?.tool_calls?.[0]?.function.name };
        results.push(row);
        for (const v of variants) {
          v.view.push(...history.slice(v.seen).map((message) => {
            const next = { ...message };
            delete next.id;
            delete next.modelId;
            return next;
          }));
          v.seen = history.length;
          const allowance = (report.contextTokens - report.outputTokens) / density - overhead;
          if (size(v.view) > allowance) {
            v.view = conversationContext({
              messages: v.view,
              contextTokens: report.outputTokens + Math.ceil(overhead * density) + Math.floor((report.contextTokens - report.outputTokens - overhead * density) * (1 - v.headroom)),
              outputTokens: report.outputTokens,
              overheadTokens: Math.ceil(overhead * density),
              tokensPerByte: density,
            });
            v.compactions++;
          }

          const calls = new Set(v.view.flatMap((m) => (m.toolCalls ?? []).map((c) => c.id)));
          for (const m of v.view)
            if (m.role === 'tool' && !calls.has(m.toolCallId))
              throw new Error('Orphan tool result in experiment');
          if (!v.view.some((m) => m.role === 'user' && m.content === history[currentUser].content))
            throw new Error('Current assignment missing in experiment');

          const value = JSON.stringify(wire(v.view));
          v.bytes += Buffer.byteLength(value);
          v.chars += value.length;
          if (v.prev) {
            const common = prefix(v.prev, value);
            v.sharedChars += common;
            if (common < 20000)
              v.earlyBreaks++;
          }

          v.prev = value;
        }
        density = Math.max(density, input / (size(projected) + overhead));
        prev = text;
        prevTools = toolHash;
        prevSystem = systemHash;
      }
      experiments.push(...variants.map((v) => ({ attempt, sessionId: session.id, connection: session.modelId, requests: requests.length, headroom: v.headroom, compactions: v.compactions, bytes: v.bytes, earlyBreaks: v.earlyBreaks, sharedChars: v.sharedChars, chars: v.chars })));
    }
  }
  await fs.writeFile(path.join(output, 'replay.json'), JSON.stringify(results, null, 2));
  await fs.writeFile(path.join(output, 'projection-experiments.json'), JSON.stringify(experiments, null, 2));
  for (const attempt of ['attempt-6-final', 'attempt-7-completed'])
    for (const connection of ['flash-main', 'flash-worker', 'flash-review']) {
      const rr = results.filter((r) => r.attempt === attempt && r.connection === connection);
      if (!rr.length)
        continue;

      const prefixes = rr.map((r) => r.sharedPrefixChars).filter((x) => x !== null).sort((a, b) => a - b);
      console.log(JSON.stringify({
        attempt,
        connection,
        requests: rr.length,
        exact: rr.filter((r) => r.exact).length,
        projected: rr.filter((r) => r.omitted > 0).length,
        systemChanges: rr.filter((r) => r.systemChanged).length,
        toolChanges: rr.filter((r) => r.toolsChanged).length,
        medianPrefixChars: prefixes[Math.floor(prefixes.length / 2)],
        minPrefixChars: prefixes[0],
      }));
    }
  if (results.some((row) => !row.exact))
    throw new Error('Replay message count or length differs from its recorded counters.');

  console.log(JSON.stringify({
    matchedRequestCounters: results.length,
    output,
  }));
} finally {
  db.close();
  await app.close();
  await fs.rm(dir, {
    recursive: true,
    force: true,
  });
}
