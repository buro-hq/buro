import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const loadedModels = (models) => models?.map(({ name, digest, size, size_vram, context_length, runner }) => ({ name, digest, size, size_vram, context_length, runner }));

/** Publishes local metering and acceptance without endpoint identities, prompts or private errors. */
export const summarizeRtx = (report) => {
  const requests = report.requests.map(({ sequence, label, model, thinking, contextTokens, outputTokens, bytes, status, httpStatus, headerSeconds, usage, timing, nativeTiming, nativeTimingUnavailable, finish, wallSeconds, failureCode, outcome, continuationObserved }) => ({
    sequence,
    label,
    model,
    thinking,
    contextTokens,
    outputTokens,
    bytes,
    status,
    httpStatus,
    headerSeconds,
    usage,
    timing,
    nativeTiming,
    nativeTimingUnavailable,
    finish,
    wallSeconds,
    failureCode,
    outcome,
    continuationObserved,
    ...(usage?.outputTokens !== undefined && timing?.outputSeconds > 0 ? { decodeTokensPerSecond: usage.outputTokens / timing.outputSeconds } : {}),
    ...(nativeTiming?.predicted_n !== undefined && nativeTiming?.predicted_ms > 0 ? { nativeDecodeTokensPerSecond: nativeTiming.predicted_n * 1000 / nativeTiming.predicted_ms } : {}),
  }));
  return {
    suite: report.suite,
    sourceRevision: report.sourceRevision,
    runtimeRevision: report.runtimeRevision,
    scriptHash: report.scriptHash,
    harnessManifest: report.harnessManifest,
    protocol: report.protocol,
    plan: report.plan,
    model: report.model,
    controls: report.controls.map(({ name, passed }) => ({ name, passed })),
    preflight: {
      toolCallPassed: report.preflight.toolCallPassed,
      followUpPassed: report.preflight.followUpPassed,
      gpuResident: report.preflight.gpuResident,
      interrupted: report.preflight.interrupted,
      cancellation: report.preflight.cancellation && Object.fromEntries(['passed', 'firstDataSeconds', 'elapsedSeconds', 'code', 'reason'].map((key) => [key, report.preflight.cancellation[key]])),
      loadedAfterProbe: loadedModels(report.preflight.loadedAfterProbe),
      finalLoadedModels: loadedModels(report.preflight.finalLoadedModels),
    },
    cases: report.cases.map((entry) => ({
      label: entry.label,
      mode: entry.mode,
      kind: entry.kind,
      checks: entry.checks,
      fixtureHash: entry.fixtureHash,
      status: entry.status,
      failureKind: entry.status === 'completed' ? undefined : entry.error?.includes('model-attempt budget') ? 'shared-request-limit' : entry.error?.includes('malformed JSON') ? 'malformed-model-response' : 'other',
      passed: entry.passed,
      targetPassed: entry.verification?.passed,
      allowedFilesOnly: entry.allowedFilesOnly,
      typesPassed: entry.types?.passed,
      lintPassed: entry.lint?.passed,
      assignmentShapeMatched: entry.assignmentShapeMatched,
      executionSeconds: entry.executionSeconds,
      wallSeconds: entry.wallSeconds,
      attempts: entry.ledger.attempts,
      unknownAttempts: entry.ledger.unknownAttempts,
      usage: entry.ledger.usage,
      sessions: entry.analysis.sessions.map(({ role, status, attempts, reportedAttempts, usage, toolCounts, failedTools, finalReportBytes, compactions, repeatWarnings }) => ({ role, status, attempts, reportedAttempts, usage, toolCounts, failedTools, finalReportBytes, compactions, repeatWarnings })),
      directCollaborators: entry.analysis.directCollaborators,
      nestedCollaborators: entry.analysis.nestedCollaborators,
      identicalReadRepeats: entry.analysis.identicalReadRepeats,
      crossSessionReadRepeats: entry.analysis.crossSessionReadRepeats,
      duplicateReadBytes: entry.analysis.duplicateReadBytes,
      handoffs: entry.analysis.handoffs,
      finishCounts: Object.fromEntries(['tools', 'stop', 'length'].map((finish) => [finish, entry.analysis.timeline.filter((row) => row.event === 'model.completed' && row.finish === finish).length])),
    })),
    observedRequests: requests.length,
    unknownUsageRequests: requests.filter((row) => row.usage === undefined).length,
    incompleteRequests: requests.filter((row) => !['completed', 'failed', 'rejected'].includes(row.status)).length,
    requests,
    limitations: report.limitations,
  };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const report = JSON.parse(await fs.readFile(path.join(process.argv[2], 'report.json'), 'utf8'));
  const summary = summarizeRtx(report);
  summary.summaryScriptHash = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
  if (process.argv[3])
    await fs.writeFile(process.argv[3], JSON.stringify(summary, null, 2) + '\n');

  console.log(JSON.stringify({
    observedRequests: summary.observedRequests,
    unknownUsageRequests: summary.unknownUsageRequests,
    cases: summary.cases.map(({ label, status, passed, targetPassed, typesPassed, lintPassed }) => ({ label, status, passed, targetPassed, typesPassed, lintPassed })),
  }, null, 2));
}
