import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../../modules/application/create-application.ts';
import { projectContext } from '../../modules/sessions/context.ts';

const directory = path.resolve(process.argv[2] ?? 'artifacts/efficiency-matrix-2026-11-28-followup');
const matrix = JSON.parse(await fs.readFile(path.join(directory, 'report.json'), 'utf8'));
const before = await import(pathToFileURL(path.join(directory, 'context-before-progress-fix.ts')).href);
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-context-audit-'));
const app = await createApplication({
  directory: temporary,
});
const overheadBytes = Buffer.byteLength(JSON.stringify({
  tools: app.tools.definitions({
    readOnly: false,
  }),
  schema: undefined,
}));
const cases = [];
try {
  for (const entry of matrix.cases) {
    const db = new DatabaseSync(path.join(directory, entry.label, 'data/private/state.sqlite'), {
      readOnly: true,
    });
    const read = (namespace) => db.prepare('SELECT data FROM records WHERE namespace=?').all(namespace).map((row) => JSON.parse(row.data));
    try {
      const conversations = read('conversations');
      const continuations = new Map(read('model-continuations').map((row) => [`${row.sessionId}:${row.messageId}`, row.continuation]));
      const sessions = conversations.filter((row) => row.sequence === -1);
      const attempts = read('usage');
      for (const session of sessions) {
        const history = conversations.filter((row) => row.sessionId === session.id && row.sequence >= 0).sort((a, b) => a.sequence - b.sequence).map((row) => ({ ...row.message, ...(continuations.has(`${session.id}:${row.message.id}`) ? { continuation: continuations.get(`${session.id}:${row.message.id}`) } : {}) }));
        const rows = attempts.filter((row) => row.sessionId === session.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const result = { label: entry.label, role: session.parentId ? 'collaborator' : 'main' };
        for (const [name, selector] of [['before', before.projectContext], ['after', projectContext]]) {
          let previous;
          const metrics = { requests: 0, requestsAfterTools: 0, lostLatestExchange: 0, summarizedLatestExchange: 0, errors: 0 };
          for (const row of rows) {
            const messages = history.slice(0, row.context.historyMessages);
            let start = messages.length - 1;
            while (messages[start]?.role === 'tool')
              start--;
            const exchange = messages.at(-1)?.role === 'tool' ? messages.slice(start) : [];
            metrics.requests++;
            if (exchange.length)
              metrics.requestsAfterTools++;

            try {
              const projection = selector({
                id: 'audit',
                revision: 'one',
                previous,
                messages,
                contextTokens: matrix.model.contextTokens,
                outputTokens: matrix.model.outputTokens,
                overheadTokens: Math.ceil(overheadBytes * row.context.density),
                tokensPerByte: row.context.density,
              });
              previous = projection.state;
              const retained = (id) => previous.entries.some((entry) => entry.id === id || entry.summaryIds?.includes(id));
              if (exchange.some((message) => !retained(message.id)))
                metrics.lostLatestExchange++;

              if (exchange.length && previous.entries.some((entry) => entry.summaryIds?.includes(exchange.at(-1).id)))
                metrics.summarizedLatestExchange++;
            } catch { metrics.errors++; }
          }
          result[name] = metrics;
        }
        cases.push(result);
      }
    } finally { db.close(); }
  }
} finally {
  await app.close();
  await fs.rm(temporary, {
    recursive: true,
    force: true,
  });
}
const total = (name) => Object.fromEntries(['requests', 'requestsAfterTools', 'lostLatestExchange', 'summarizedLatestExchange', 'errors'].map((key) => [key, cases.reduce((sum, entry) => sum + entry[name][key], 0)]));
const report = { matrixRuntimeManifestHash: matrix.runtimeManifestHash, method: 'Both selectors use the same saved message prefixes, private continuation and recorded density. Counts include the locally blocked final attempts. This checks retention, not model quality or new cache hits.', before: total('before'), after: total('after'), cases };
if (process.argv[3])
  await fs.writeFile(process.argv[3], JSON.stringify(report, null, 2) + '\n');

console.log(JSON.stringify({
  before: report.before,
  after: report.after,
}));
