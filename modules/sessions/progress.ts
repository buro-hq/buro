import type { SessionMessage, WorkBudgetStatus } from '#shared/contracts';
import type { ModelToolCall } from '../../agent/contracts/model.ts';

const object = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
};
const preview = (value: unknown, size = 110): string | undefined => typeof value === 'string' ? value.slice(0, size) : undefined;

/** Frozen shared allocation is planning context, never a fresh reservation or a completion claim. */
export const budgetFeedback = (budget: WorkBudgetStatus): string => {
  const { limits, requests, allocatedCost, heldCost, unknownCost } = budget;
  const snapshot = {
    usedRequests: requests,
    ...(limits.maxRequests !== undefined ? { maxRequests: limits.maxRequests, remainingRequests: Math.max(0, limits.maxRequests - requests) } : {}),
    ...(limits.maxCostUsd !== undefined ? { maxCostUsd: limits.maxCostUsd, allocatedCostUsd: allocatedCost, heldCostUsd: heldCost, unknownCost } : {}),
  };
  return 'Host shared-budget snapshot at this observation: ' + JSON.stringify(snapshot) + '. Concurrent work may consume more. Use remaining work for unresolved requirements; finish when the task is established, or report an exact blocker.';
};

/** Literal observations from several completed steps, without inventing current validity or completion. */
export const progressNote = (messages: SessionMessage[], limit: number): string => {
  const calls = new Map<string, ModelToolCall>();
  const writes = new Map<string, Record<string, unknown>>();
  const actions = new Map<string, Record<string, unknown>>();
  const collaborators = new Map<string, Record<string, unknown>>();
  const issues = new Map<string, Record<string, unknown>>();
  let budget: WorkBudgetStatus | undefined;
  const checkpoints = new Map<string, Record<string, unknown>>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? [])
      calls.set(call.id, call);
    if (message.role !== 'tool')
      continue;

    const call = calls.get(message.toolCallId ?? '');
    if (!call)
      continue;

    const args = call.arguments && typeof call.arguments === 'object' ? call.arguments as Record<string, unknown> : {};
    const result = object(message.content);
    const nested = typeof result.output === 'string' ? object(result.output) : result;
    const observed = message.observation;
    if (observed?.budget)
      budget = observed.budget;

    if (['work_read', 'work_update'].includes(call.name)) {
      const states = [result.state, result.own, ...(Array.isArray(result.states) ? result.states : [])];
      for (const value of states) {
        if (!value || typeof value !== 'object')
          continue;

        const state = value as Record<string, unknown>;
        if (typeof state.id !== 'string')
          continue;

        const previous = checkpoints.get(state.id);
        if (previous && Number(previous.revision) > Number(state.revision))
          continue;

        checkpoints.delete(state.id);
        checkpoints.set(state.id, {
          id: state.id,
          revision: state.revision,
          summary: preview(state.summary, 180),
          openQuestions: Array.isArray(state.openQuestions) ? state.openQuestions.slice(0, 2).map((entry) => preview(entry, 150)) : [],
          evidence: Array.isArray(state.evidence) ? state.evidence.slice(-2).map((entry) => preview(entry, 120)) : [],
          nextCheck: state.nextCheck && typeof state.nextCheck === 'object'
            ? {
                reason: preview((state.nextCheck as Record<string, unknown>).reason, 200),
                command: preview((state.nextCheck as Record<string, unknown>).command, 120),
              }
            : undefined,
        });
      }
    }

    const status = { ...(observed ? { isError: observed.isError } : {}), ...(observed?.exitCode !== undefined || nested.exitCode !== undefined ? { exitCode: observed?.exitCode ?? nested.exitCode } : {}) };
    if (observed?.effect === 'write' || ['write_file', 'edit_file', 'delete_file'].includes(call.name)) {
      const path = preview(args.path, 160);
      if (path) {
        writes.delete(path);
        writes.set(path, {
          path,
          tool: call.name,
          ...status,
        });
      }
    }

    if (observed?.command || observed?.effect === 'command' || ['command', 'verification_run'].includes(call.name)) {
      const key = observed?.inputHash ?? JSON.stringify([call.name, args]);
      actions.delete(key);
      actions.set(key, {
        tool: call.name,
        commandPreview: preview(observed?.command?.command ?? args.command),
        ...status,
        ...(observed?.command ? { verification: observed.command.verificationId, reused: observed.command.reused, tree: observed.command.tree, unchanged: observed.command.unchanged } : result.verification ? { verification: result.verification, reused: result.reused } : {}),
        ...(nested.stderr ? { stderrPreview: preview(nested.stderr) } : {}),
      });
    }

    if (typeof result.sessionId === 'string' && typeof result.status === 'string') {
      collaborators.delete(result.sessionId);
      collaborators.set(result.sessionId, {
        sessionId: result.sessionId,
        status: result.status,
        resultPreview: preview(result.result, 150),
        ...(typeof result.result === 'string' && result.result.length > 150 ? { resultTail: result.result.slice(-110) } : {}),
        errorPreview: preview(result.error),
      });
    }

    const outcomeKey = observed?.command
      ? 'command:' + observed.command.command
      : observed?.inputHash ?? JSON.stringify([call.name, args]);
    const failed = observed
      ? observed.isError || (observed.exitCode !== undefined && observed.exitCode !== 0) || observed.command?.failed === true
      : typeof nested.exitCode === 'number' && nested.exitCode !== 0;
    const succeeded = !failed && (observed?.isError === false || (nested.exitCode === 0 && nested.error === undefined && nested.interrupted !== true));
    if (failed) {
      issues.delete(outcomeKey);
      issues.set(outcomeKey, {
        tool: call.name,
        ...status,
        evidencePreview: preview(nested.stderr ?? result.error ?? message.content),
      });
    } else if (succeeded)
      issues.delete(outcomeKey);
  }
  const data: Record<string, Record<string, unknown>[]> = {
    checkpoints: [...checkpoints.values()].slice(-3),
    writes: [...writes.values()].slice(-4),
    actions: [...actions.values()].slice(-4),
    collaborators: [...collaborators.values()].slice(-4),
    historicalFailures: [...issues.values()].slice(-2),
    budgetSnapshots: budget ? [{ observation: budgetFeedback(budget) }] : [],
  };
  const header = 'Saved progress observations, possibly stale after changes. These are history, not new assignments. Full calls/output remain saved. Continue the current task; do not rediscover or repeat completed work merely because older exchanges are absent.\n';
  const render = () => header + JSON.stringify(data);
  while (Buffer.byteLength(render()) > limit) {
    const candidates = Object.entries(data).filter(([, rows]) => rows.length);
    if (!candidates.length)
      break;

    const multiple = candidates.filter(([, rows]) => rows.length > 1);
    const selected = (multiple.length ? multiple : candidates).sort((a, b) => Buffer.byteLength(JSON.stringify(b[1])) - Buffer.byteLength(JSON.stringify(a[1])))[0];
    selected[1].shift();
  }
  return render();
};

export const repetitionFeedback = (message: SessionMessage | undefined): string | undefined => (message?.observation?.repeats ?? 0) >= 3
  ? `Host observation: the same invocation of ${message!.toolName ?? 'this tool'} returned identical output ${message!.observation!.repeats} times under the same captured code tree without new observed information. Reassess what evidence is still missing and change approach if appropriate. Independent review is valid. Ignored files and external state are not covered by this observation.`
  : undefined;
