import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const directory = path.resolve(process.argv[2]);
const matrix = JSON.parse(await fs.readFile(path.join(directory, 'report.json'), 'utf8'));
const median = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length ? sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2 : undefined;
};
const cases = matrix.cases.map((entry) => {
  const db = new DatabaseSync(path.join(directory, entry.label, 'data/private/state.sqlite'), {
    readOnly: true,
  });
  let freshChecks = 0;
  let reusedChecks = 0;
  try {
    const activity = db.prepare("SELECT data FROM records WHERE namespace='activity'").all().map((row) => JSON.parse(row.data));
    for (const row of activity.filter((row) => row.type === 'tool.completed' && row.data.call.name === 'verification_run')) {
      try {
        const result = JSON.parse(row.data.result.content);
        if (result.reused === true)
          reusedChecks++;

        if (result.reused === false)
          freshChecks++;
      } catch { /* Tool failures may be plain text. */ }
    }
  } finally { db.close(); }
  return {
    label: entry.label,
    fixtureId: entry.fixtureId,
    history: entry.history,
    mode: entry.mode,
    teamWidth: entry.teamWidth ?? (entry.mode === 'team' ? 1 : 0),
    repeat: entry.repeat,
    status: entry.status,
    ...(entry.runError ? { runError: entry.runError } : {}),
    passed: entry.passed,
    verification: entry.verification,
    allowedFilesOnly: entry.allowedFilesOnly,
    filesPassed: entry.filesPassed,
    ...(entry.stopReason ? { stopReason: entry.stopReason } : {}),
    requests: entry.requests,
    wallSeconds: entry.wallSeconds,
    ledger: entry.ledger,
    sessions: entry.analysis.sessions.map((session) => Object.fromEntries(Object.entries(session).filter(([key]) => key !== 'repeatedTaskInUserMessage'))),
    handoffs: entry.analysis.handoffs,
    identicalReadRepeats: entry.analysis.identicalReadRepeats,
    crossSessionReadRepeats: entry.analysis.crossSessionReadRepeats,
    duplicateReadBytes: entry.analysis.duplicateReadBytes,
    freshChecks,
    reusedChecks,
  };
});
const width = (entry) => entry.teamWidth ?? (entry.mode === 'team' ? 1 : 0);
const groups = [...new Set(matrix.plan.map((entry) => JSON.stringify([entry.fixtureId, entry.history, entry.mode, width(entry)])))].map((key) => {
  const [fixtureId, history, mode, teamWidth] = JSON.parse(key);
  const rows = cases.filter((entry) => entry.fixtureId === fixtureId && entry.history === history && entry.mode === mode && width(entry) === teamWidth);
  const successes = rows.filter((entry) => entry.passed);
  return {
    fixtureId,
    history,
    mode,
    teamWidth,
    planned: matrix.plan.filter((entry) => entry.fixtureId === fixtureId && entry.history === history && entry.mode === mode && width(entry) === teamWidth).length,
    attempted: rows.length,
    completedAndPassed: successes.length,
    filesPassed: rows.filter((entry) => entry.filesPassed).length,
    medianRequestsAllAttempts: median(rows.map((entry) => entry.requests)),
    medianWallSecondsAllAttempts: median(rows.map((entry) => entry.wallSeconds)),
    medianKnownCostAllAttempts: median(rows.map((entry) => entry.ledger.estimatedCost)),
    medianCostSuccessfulCompleteUsage: median(successes.filter((entry) => !entry.ledger.partial).map((entry) => entry.ledger.estimatedCost)),
    compactions: rows.reduce((sum, entry) => sum + entry.sessions.reduce((sum, session) => sum + session.compactions, 0), 0),
    identicalReadRepeats: rows.reduce((sum, entry) => sum + entry.identicalReadRepeats, 0),
    reusedChecks: rows.reduce((sum, entry) => sum + entry.reusedChecks, 0),
  };
});
const report = {
  measuredAt: matrix.measuredAt,
  runtimeManifestHash: matrix.runtimeManifestHash,
  model: matrix.model,
  pricing: matrix.pricing,
  applicationBudget: matrix.applicationBudget,
  allowance: matrix.allowance,
  overall: {
    planned: matrix.plan.length,
    attempted: cases.length,
    completedAndPassed: cases.filter((entry) => entry.passed).length,
    filesPassed: cases.filter((entry) => entry.filesPassed).length,
    knownEstimatedUsd: cases.reduce((sum, entry) => sum + (entry.ledger.estimatedCost ?? 0), 0),
    freshChecks: cases.reduce((sum, entry) => sum + entry.freshChecks, 0),
    reusedChecks: cases.reduce((sum, entry) => sum + entry.reusedChecks, 0),
  },
  limitations: [...matrix.limitations, 'All-attempt medians include capped/failed flows. Successful-cost medians are conditional on success and complete usage; compare completion counts first.', 'Identical reads can be justified by safe editing or independent review and are not all avoidable waste.'],
  groups,
  cases,
};
if (process.argv[3])
  await fs.writeFile(process.argv[3], JSON.stringify(report, null, 2) + '\n');

console.log(JSON.stringify({
  overall: report.overall,
  groups,
}, null, 2));
