import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { usageCost } from '../../modules/usage/cost.ts';

/** Publishes metering and outcomes; private prompts, credentials, identities and raw logs stay local. */
export const summarizeCompletion = (report) => {
  const cases = report.cases.map((entry) => ({
    label: entry.label,
    fixtureId: entry.fixtureId,
    mode: entry.mode,
    arm: entry.arm,
    status: entry.status,
    failureKind: entry.status === 'completed' ? undefined : entry.error?.includes('model-attempt budget') ? 'shared-request-limit' : entry.error?.includes('malformed JSON') ? 'malformed-model-response' : 'other',
    passed: entry.passed,
    filesPassed: entry.filesPassed,
    allowedFilesOnly: entry.allowedFilesOnly,
    typesPassed: entry.qa.types.passed,
    lintPassed: entry.qa.lint.passed,
    assignmentShapeMatched: entry.assignmentShapeMatched,
    physicalRequests: entry.physicalRequests,
    executionSeconds: entry.executionSeconds,
    wallSeconds: entry.wallSeconds,
    usage: entry.ledger.usage,
    estimatedCostUsd: entry.ledger.estimatedCost,
    unknownAttempts: entry.ledger.unknownAttempts,
    partialCost: entry.ledger.partial,
    budget: entry.ledger.budget,
    diagnostics: {
      sessions: entry.analysis.sessions.map(({ role, status, attempts, reportedAttempts, usage, toolCounts, failedTools, finalReportBytes, compactions, repeatWarnings }) => ({ role, status, attempts, reportedAttempts, usage, toolCounts, failedTools, finalReportBytes, compactions, repeatWarnings })),
      finishes: Object.fromEntries(['tools', 'stop', 'length'].map((finish) => [finish, entry.analysis.timeline.filter((row) => row.event === 'model.completed' && row.finish === finish).length])),
      directCollaborators: entry.analysis.directCollaborators,
      nestedCollaborators: entry.analysis.nestedCollaborators,
      identicalReadRepeats: entry.analysis.identicalReadRepeats,
      crossSessionReadRepeats: entry.analysis.crossSessionReadRepeats,
      duplicateReadBytes: entry.analysis.duplicateReadBytes,
      handoffs: entry.analysis.handoffs,
    },
  }));
  const groups = ['baseline', 'candidate'].map((arm) => {
    const observed = cases.filter((entry) => entry.arm === arm);
    const physical = report.requests.filter((row) => report.plan.find((entry) => entry.label === row.label)?.arm === arm);
    const knownCosts = physical.map((row) => usageCost({
      usage: row.usage,
      pricing: report.pricing.estimateRates,
    }));
    return {
      arm,
      planned: report.plan.filter((entry) => entry.arm === arm).length,
      observed: observed.length,
      passed: observed.filter((entry) => entry.passed).length,
      filesPassed: observed.filter((entry) => entry.filesPassed).length,
      typesPassed: observed.filter((entry) => entry.typesPassed).length,
      lintPassed: observed.filter((entry) => entry.lintPassed).length,
      completed: observed.filter((entry) => entry.status === 'completed').length,
      assignmentShapeMatched: observed.filter((entry) => entry.assignmentShapeMatched).length,
      physicalRequests: physical.length,
      knownEstimateUsd: knownCosts.reduce((sum, cost) => sum + (cost.value ?? 0), 0),
      partialCostRequests: knownCosts.filter((cost) => cost.partial).length,
      identicalReadRepeats: observed.reduce((sum, entry) => sum + entry.diagnostics.identicalReadRepeats, 0),
      crossSessionReadRepeats: observed.reduce((sum, entry) => sum + entry.diagnostics.crossSessionReadRepeats, 0),
      toolCounts: observed.flatMap((entry) => entry.diagnostics.sessions).reduce((counts, session) => {
        for (const [name, count] of Object.entries(session.toolCounts))
          counts[name] = (counts[name] ?? 0) + count;
        return counts;
      }, {}),
    };
  });
  const pairs = [...new Set(report.plan.map((entry) => entry.fixtureId + ':' + entry.mode))].map((key) => {
    const [fixtureId, mode] = key.split(':');
    const observed = cases.filter((entry) => entry.fixtureId === fixtureId && entry.mode === mode);
    return { fixtureId, mode, complete: observed.length === 2, arms: observed.map((entry) => ({ arm: entry.arm, passed: entry.passed, filesPassed: entry.filesPassed, typesPassed: entry.typesPassed, lintPassed: entry.lintPassed, completed: entry.status === 'completed', physicalRequests: entry.physicalRequests, executionSeconds: entry.executionSeconds })) };
  });
  return {
    sourceRevision: report.sourceRevision,
    runtimeRevisions: report.runtimeRevisions,
    scriptHash: report.scriptHash,
    harnessManifest: report.harnessManifest,
    protocol: report.protocol,
    model: report.model,
    pricing: report.pricing,
    plan: report.plan,
    controls: report.baselines.map((entry) => ({ fixtureId: entry.fixtureId, passed: entry.passed, originalPassed: entry.originalPassed, regressedPassed: entry.regressedPassed })),
    allowance: report.allowance,
    groups,
    pairs,
    cases,
    requests: report.requests.map(({ label, bytes, status, httpStatus, usage, reservedUsd, settledUsd, wallSeconds, thinking, model, sentAt }) => ({ label, bytes, status, httpStatus, usage, reservedUsd, settledUsd, wallSeconds, thinking, model, sentAt })),
    limitations: [...report.limitations, 'Repeated-read diagnostics match exact tool arguments and results, not all semantically duplicate work.', 'Different observed case counts are not a balanced aggregate comparison. Use complete matched pairs and retain incomplete cases.'],
  };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const report = JSON.parse(await fs.readFile(path.join(process.argv[2], 'report.json'), 'utf8'));
  const summary = summarizeCompletion(report);
  summary.summaryScriptHash = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
  if (process.argv[3])
    await fs.writeFile(process.argv[3], JSON.stringify(summary, null, 2) + '\n');

  console.log(JSON.stringify({
    allowance: summary.allowance,
    groups: summary.groups,
    pairs: summary.pairs,
  }, null, 2));
}
