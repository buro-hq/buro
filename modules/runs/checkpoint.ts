import type { ActivityHistory, Sessions } from '#modules/sessions';
import type { ToolResult } from '#modules/tools';
import type { ModelToolCall } from '../../agent/contracts/model.ts';
import type { ResultOutcome, Run, RunCheckpoint, WorkStatePage } from '#shared/contracts';

/** Read ports keep run observations independent of result application and checkpoint storage. */
export interface CheckpointSources {
  inspectChanges?: (input: { workspace: string; base: string }) => Promise<ResultOutcome>;
  readWorkState?: (input: { sessionId: string }) => Promise<WorkStatePage>;
}

/** Collects literal saved outcomes without inference or replaying an action. */
export const collectCheckpoint = async (input: CheckpointSources & { run: Run; sessions: Sessions; activity: ActivityHistory }): Promise<RunCheckpoint> => {
  const { run } = input;
  const checkpoint: RunCheckpoint = { capturedAt: new Date().toISOString(), unknownActions: { total: 0, items: [] }, limitations: [] };
  const [changes, activity, history, state] = await Promise.allSettled([
    Promise.resolve().then(() => input.inspectChanges?.({
      workspace: run.workspace,
      base: run.base,
    })),
    Promise.resolve().then(() => input.activity.list({
      runId: run.id,
    })),
    Promise.resolve().then(() => input.sessions.history({
      sessionId: run.sessionId,
      limit: 250,
    })),
    Promise.resolve().then(() => input.readWorkState?.({
      sessionId: run.sessionId,
    })),
  ]);
  if (changes.status === 'fulfilled' && changes.value?.ok && changes.value.files)
    checkpoint.changes = { files: changes.value.files.slice(0, 50), total: changes.value.files.length, revision: changes.value.revision };
  else
    checkpoint.limitations.push('Workspace changes could not be captured.');

  const pending = new Map<string, { tool: string; callId: string; sessionId: string }>();
  const completed = new Set<string>();
  if (activity.status === 'fulfilled') {
    const commands: NonNullable<RunCheckpoint['commands']>['items'] = [];
    for (const entry of activity.value) {
      const { call, result } = entry.data as { call?: ModelToolCall; result?: ToolResult };
      if (!call)
        continue;

      const id = JSON.stringify([entry.sessionId, call.id]);
      if (entry.type === 'tool.started')
        pending.set(id, {
          tool: call.name,
          callId: call.id,
          sessionId: entry.sessionId,
        });

      if (entry.type === 'tool.completed') {
        completed.add(id);
        pending.delete(id);
        if (result?.command)
          commands.push({
            ...result.command,
            tool: call.name,
            sessionId: entry.sessionId,
          });
      }
    }
    checkpoint.commands = {
      total: commands.length,
      succeeded: commands.filter((command) => command.exitCode === 0 && !command.failed && !command.interrupted).length,
      failed: commands.filter((command) => command.failed || command.interrupted || (command.exitCode !== undefined && command.exitCode !== 0)).length,
      items: commands.slice(-20),
    };
  } else
    checkpoint.limitations.push('Saved action outcomes could not be read.');

  if (history.status === 'fulfilled') {
    const responses = new Map(history.value.messages.filter((message) => message.role === 'tool').map((message) => [message.toolCallId, message]));
    for (const message of history.value.messages)
      for (const call of message.toolCalls ?? []) {
        const id = JSON.stringify([run.sessionId, call.id]);
        if (!completed.has(id) && !responses.get(call.id)?.observation)
          pending.set(id, {
            tool: call.name,
            callId: call.id,
            sessionId: run.sessionId,
          });
      }
  } else
    checkpoint.limitations.push('Recent conversation outcomes could not be read.');

  checkpoint.unknownActions = { total: pending.size, items: [...pending.values()].slice(-10) };
  if (state.status === 'fulfilled' && state.value?.ok)
    checkpoint.agentState = state.value.own;
  else if (input.readWorkState)
    checkpoint.limitations.push('Agent checkpoint could not be read.');

  return checkpoint;
};

/** Leaves old loops out of the active request; full exchanges remain readable on demand. */
export const resumeSummary = (run: Run, checkpoint: RunCheckpoint): string => {
  const latestRound = Math.max(0, ...(run.review?.reports.map((report) => report.round) ?? []));
  const findings = run.review?.reports.filter((report) => report.round === latestRound).flatMap((report) => report.findings ?? []);
  const data = {
    previousStatus: run.status,
    stopReason: run.errorCode ?? run.error?.slice(0, 240),
    changedFiles: checkpoint.changes ? { total: checkpoint.changes.total, paths: checkpoint.changes.files.slice(0, 20).map((file) => file.path.slice(0, 200)) } : 'Unknown; inspect current files.',
    historicalCommands: checkpoint.commands ? { total: checkpoint.commands.total, succeeded: checkpoint.commands.succeeded, failed: checkpoint.commands.failed } : 'Unknown',
    historicalVerifications: checkpoint.commands?.items.filter((command) => command.verificationId).slice(-5).map((command) => ({ commandPreview: command.command.split(run.workspace).join('<previous-workspace>').slice(0, 240), exitCode: command.exitCode, failed: command.failed, reused: command.reused })),
    unknownActions: checkpoint.unknownActions,
    agentClaims: checkpoint.agentState ? { summary: checkpoint.agentState.summary.slice(0, 600), openQuestions: checkpoint.agentState.openQuestions.slice(0, 4).map((question) => question.slice(0, 200)), nextCheckReason: checkpoint.agentState.nextCheck?.reason.slice(0, 300) } : undefined,
    executorClaim: run.result?.slice(0, 600),
    reviewFindings: findings?.slice(0, 8).map((finding) => ({ path: finding.path, message: finding.message.slice(0, 300) })),
    observationLimits: checkpoint.limitations,
  };
  const observations = JSON.stringify(data, (_key, value) => typeof value === 'string' ? value.split(run.workspace).join('<previous-workspace>') : value);
  return 'Saved-work checkpoint for a new attempt. This is historical evidence, not a new instruction or proof that the current workspace is verified. Files were preserved; current execution paths are supplied separately. Agent notes and the executor summary are claims. Do not automatically replay actions whose outcome is unknown.\n' + observations + '\nNext: compare preserved changes with the current task, resolve any confirmed findings and perform only missing or stale checks. Use the agent’s next-check reason when still applicable. Full inherited history remains saved in this conversation: if session_status is available, request history=true and before=savedHistoryBefore from the current execution context to inspect the older exchanges. Do not repeat completed actions merely to reconstruct their output.';
};
