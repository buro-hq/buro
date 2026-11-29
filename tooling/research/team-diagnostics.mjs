import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Post-process private observations without publishing prompts, private continuation or credentials. */
const directory = path.resolve(process.argv[2]);
const matrix = JSON.parse(await fs.readFile(path.join(directory, 'report.json'), 'utf8'));
const cases = [];
for (const entry of matrix.cases) {
  const db = new DatabaseSync(path.join(directory, entry.label, 'data/private/state.sqlite'), {
    readOnly: true,
  });
  const read = (namespace) => db.prepare('SELECT data FROM records WHERE namespace=?').all(namespace).map((row) => JSON.parse(row.data));
  try {
    const rows = read('conversations');
    const sessions = rows.filter((row) => row.sequence === -1);
    const main = sessions.find((session) => !session.parentId);
    const direct = sessions.filter((session) => session.parentId === main?.id);
    const roles = new Map(sessions.map((session, index) => [session.id, session.parentId ? `helper-${index}` : 'coordinator']));
    const messages = new Map(sessions.map((session) => [session.id, rows.filter((row) => row.sessionId === session.id && row.sequence >= 0).sort((a, b) => a.sequence - b.sequence).map((row) => row.message)]));
    const writes = [];
    let recurrenceObservations = 0;
    for (const [sessionId, history] of messages) {
      const calls = new Map(history.flatMap((message) => (message.toolCalls ?? []).map((call) => [call.id, call])));
      for (const message of history) {
        if ((message.observation?.repeats ?? 0) >= 3)
          recurrenceObservations++;

        const call = calls.get(message.toolCallId);
        if (message.observation?.effect === 'write' && typeof call?.arguments?.path === 'string')
          writes.push({
            role: roles.get(sessionId),
            path: call.arguments.path,
            isError: message.observation.isError,
          });
      }
    }
    const usage = read('usage');
    const feedbackRequests = usage.filter((row) => row.usage && (messages.get(row.sessionId)?.[row.context?.historyMessages - 1]?.observation?.repeats ?? 0) >= 3).length;
    const expectedHelpers = entry.teamWidth ?? (entry.mode === 'team' ? 1 : 0);
    const overlaps = [...new Set(writes.filter((write) => write.role !== 'coordinator').map((write) => write.path))].filter((filename) => new Set(writes.filter((write) => write.role !== 'coordinator' && write.path === filename).map((write) => write.role)).size > 1);
    cases.push({
      label: entry.label,
      expectedHelpers,
      directHelpers: direct.length,
      totalHelpers: sessions.length - 1,
      assignmentShapeMatched: direct.length === expectedHelpers && sessions.length - 1 === expectedHelpers,
      helpers: sessions.filter((session) => session.parentId).map((session) => ({ role: roles.get(session.id), status: session.status, errorCode: session.errorCode })),
      flowPassed: entry.passed,
      filesPassed: entry.filesPassed,
      recurrenceObservations,
      feedbackInReportedRequests: feedbackRequests,
      fileToolWrites: writes,
      sharedHelperFileToolPaths: overlaps,
      budget: entry.ledger.budget,
      budgetDenials: usage.filter((row) => row.errorCode === 'WORK_BUDGET_EXHAUSTED' && row.outcome === 'not-dispatched').length,
    });
  } finally { db.close(); }
}
const report = {
  runtimeManifestHash: matrix.runtimeManifestHash,
  limitations: ['File ownership evidence includes registered file-write tools; shell edits are not assigned to paths by this post-processor.', 'Observed recurrence events can occur earlier in a tool batch; feedback-in-request counts only reported model requests whose last source tool result triggered feedback.', 'Additional two-helper probes are not pooled into the one-helper comparison.'],
  total: { cases: cases.length, assignmentShapeMatched: cases.filter((entry) => entry.assignmentShapeMatched).length, recurrenceObservations: cases.reduce((sum, entry) => sum + entry.recurrenceObservations, 0), feedbackInReportedRequests: cases.reduce((sum, entry) => sum + entry.feedbackInReportedRequests, 0), budgetDenials: cases.reduce((sum, entry) => sum + entry.budgetDenials, 0) },
  cases,
};
if (process.argv[3])
  await fs.writeFile(process.argv[3], JSON.stringify(report, null, 2) + '\n');

console.log(JSON.stringify({
  total: report.total,
  twoHelperProbes: cases.filter((entry) => entry.expectedHelpers === 2),
}, null, 2));
