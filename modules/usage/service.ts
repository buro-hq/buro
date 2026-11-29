import type { Usage, UsageAttempt, UsageSummary } from '#shared/contracts';
import type { ModelUsage } from '../../agent/contracts/model.ts';
import type { RecordStore } from '../storage/record-store.ts';
import type { Runs } from '../runs/run.ts';
import type { Sessions } from '../sessions/session.ts';
import type { Notifications } from '../events/notifications.ts';
import { usageCost } from './cost.ts';
import { budgetAllocation, budgetReservation } from './budget.ts';
import { ProviderFailure } from '../../agent/contracts/provider-errors.ts';

/** Owns metering records; current connection prices never rewrite historical cost. */
export class UsageService implements Usage {
  private input: {
    store: RecordStore<UsageAttempt>;
    runs: Pick<Runs, 'get'> & Partial<Pick<Runs, 'list'>>;
    sessions: Pick<Sessions, 'list'>;
    events: Notifications;
  };

  private mutations: Promise<void> = Promise.resolve();

  constructor(input: UsageService['input']) {
    this.input = input;
  }

  async record(attempt: UsageAttempt, reservation?: { inputTokens: number; outputTokens: number; bounded: boolean }): Promise<void> {
    const copy = structuredClone(attempt);
    const operation = this.mutations.then(async () => {
      const previous = await this.input.store.get(copy.id);
      const row = { ...previous, ...copy, ...(previous ? { pricing: previous.pricing, reservedCost: previous.reservedCost, createdAt: previous.createdAt } : {}) };
      if (!previous && row.status === 'running') {
        row.reservedCost = reservation
          ? budgetReservation({
              ...reservation,
              pricing: row.pricing,
            })
          : undefined;
        const run = row.runId
          ? await this.input.runs.get({
              id: row.runId,
            })
          : undefined;
        const limits = run?.options?.budget;
        if (limits && (limits.maxRequests !== undefined || limits.maxCostUsd !== undefined)) {
          const group = await this.budgetRecords(run!.id);
          const allocation = budgetAllocation(group.records);
          let reason: string | undefined;
          if (group.untracked || (limits.maxCostUsd !== undefined && allocation.unknownCost))
            reason = 'Earlier usage has no reliable reservation. Its unknown spend cannot be released to admit more work.';
          else if (limits.maxRequests !== undefined && allocation.requests >= limits.maxRequests)
            reason = 'The shared model-attempt budget was reached. Saved files, collaborator results and history are preserved.';
          else if (limits.maxCostUsd !== undefined && row.reservedCost === undefined)
            reason = 'A dollar budget requires configured input/output prices and a bounded single-request backend. Native turns do not currently expose that bound. No request was dispatched.';
          else if (limits.maxCostUsd !== undefined && allocation.allocatedCost! + row.reservedCost! > limits.maxCostUsd)
            reason = 'The next request would exceed the shared dollar budget after reserving unknown and active usage. Saved work is preserved.';

          if (reason) {
            await this.input.store.save({
              ...row,
              status: 'failed',
              outcome: 'not-dispatched',
              errorCode: 'WORK_BUDGET_EXHAUSTED',
              finishedAt: new Date().toISOString(),
              reservedCost: 0,
            });
            this.changed(row);
            throw new ProviderFailure('WORK_BUDGET_EXHAUSTED', reason, {
              outcome: 'not-dispatched',
            });
          }
        }
      }

      await this.input.store.save(row);
      this.changed(row);
    });
    this.mutations = operation.catch(() => {});
    return operation;
  }

  private changed(attempt: UsageAttempt): void {
    this.input.events.publish({
      type: 'usage.updated',
      data: { runId: attempt.runId, sessionId: attempt.sessionId },
    });
  }

  private async budgetRecords(runId: string): Promise<{ records: UsageAttempt[]; untracked: boolean }> {
    const run = await this.input.runs.get({
      id: runId,
    });
    const ids = new Set<string>();
    for (let current = run; current && !ids.has(current.id); current = current.previousRunId
      ? await this.input.runs.get({
          id: current.previousRunId,
        })
      : undefined)
      ids.add(current.id);
    if (run?.budgetRootId && this.input.runs.list)
      for (const sibling of await this.input.runs.list())
        if (sibling.budgetRootId === run.budgetRootId || sibling.id === run.budgetRootId)
          ids.add(sibling.id);

    const records = (await Promise.all([...ids].map((id) => this.list({
      runId: id,
    })))).flat();
    const tracked = new Set(records.map((row) => row.sessionId));
    const sessions = (await Promise.all([...ids].map((id) => this.input.sessions.list({
      runId: id,
    })))).flat();
    return { records, untracked: sessions.some((session) => session.usage && !tracked.has(session.id)) };
  }

  async list(input: { runId: string }): Promise<UsageAttempt[]> {
    return this.input.store.list({
      where: { runId: input.runId },
    });
  }

  async summary(input: { runId: string; includePrevious?: boolean }): Promise<UsageSummary> {
    const runIds: string[] = [];
    for (let id: string | undefined = input.runId; id && !runIds.includes(id);) {
      const run = await this.input.runs.get({
        id,
      });
      if (!run)
        break;

      runIds.push(id);
      id = input.includePrevious ? run.previousRunId : undefined;
    }
    const records = (await Promise.all(runIds.map((runId) => this.list({
      runId,
    })))).flat();
    const sessions = (await Promise.all(runIds.map((runId) => this.input.sessions.list({
      runId,
    })))).flat();
    const tracked = new Set(records.map((record) => record.sessionId));
    const untracked = sessions.filter((session) => session.usage && !tracked.has(session.id));
    const usage: ModelUsage = {};
    for (const current of [...records.map((record) => record.usage), ...untracked.map((session) => session.usage)])
      for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const)
        if (current?.[field] !== undefined)
          usage[field] = (usage[field] ?? 0) + current[field];

    const costs = records.map((record) => record.outcome === 'not-dispatched'
      ? { value: 0, partial: false }
      : usageCost(record));
    const known = costs.filter((cost) => cost.value !== undefined);
    const run = await this.input.runs.get({
      id: input.runId,
    });
    const limits = run?.options?.budget;
    const group = limits ? await this.budgetRecords(input.runId) : undefined;
    return {
      runIds,
      usage,
      attempts: records.length,
      unknownAttempts: records.filter((record) => !record.usage && record.outcome !== 'not-dispatched').length,
      untrackedSessions: untracked.length,
      ...(known.length ? { estimatedCost: known.reduce((sum, cost) => sum + cost.value!, 0) } : {}),
      partial: untracked.length > 0 || costs.some((cost) => cost.partial),
      ...(limits && group ? { budget: { limits, ...budgetAllocation(group.records), ...(group.untracked ? { allocatedCost: undefined, unknownCost: true } : {}) } } : {}),
    };
  }
}
