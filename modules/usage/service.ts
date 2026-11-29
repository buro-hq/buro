import type { Usage, UsageAttempt, UsageSummary } from '#shared/contracts';
import type { ModelUsage } from '../../agent/contracts/model.ts';
import type { RecordStore } from '../storage/record-store.ts';
import type { Run, Runs } from '../runs/run.ts';
import type { Sessions } from '../sessions/session.ts';
import type { Notifications } from '../events/notifications.ts';
import { budgetReservation } from './budget.ts';
import { UsageLedger } from './ledger.ts';
import { ProviderFailure } from '../../agent/contracts/provider-errors.ts';

interface RunUsage {
  ledger: UsageLedger;
  prior: Map<string, ModelUsage>;
}

interface WorkUsage {
  ledger: UsageLedger;
  runs: Map<string, RunUsage>;
}

/** Owns durable metering and an incremental view; current prices never rewrite historical cost. */
export class UsageService implements Usage {
  private input: {
    store: RecordStore<UsageAttempt>;
    runs: Pick<Runs, 'get'> & Partial<Pick<Runs, 'list'>>;
    sessions: Pick<Sessions, 'list'>;
    events: Notifications;
  };

  private mutations: Promise<void> = Promise.resolve();
  private groups = new Map<string, WorkUsage>();
  private lineages = new Map<string, { rootId: string; ids: string[] }>();

  constructor(input: UsageService['input']) {
    this.input = input;
  }

  /** Serializes reservation and settlement; cached totals change only after the durable write. */
  async record(attempt: UsageAttempt, reservation?: { inputTokens: number; outputTokens: number; bounded: boolean }): Promise<void> {
    const copy = structuredClone(attempt);
    return this.mutate(async () => {
      const previous = await this.input.store.get(copy.id);
      const row = { ...previous, ...copy, ...(previous ? { pricing: previous.pricing, reservedCost: previous.reservedCost, createdAt: previous.createdAt, priorUsage: previous.priorUsage } : {}) };
      const run = row.runId
        ? await this.input.runs.get({
            id: row.runId,
          })
        : undefined;
      const group = run ? await this.workUsage(run) : undefined;
      const own = row.runId ? group?.runs.get(row.runId) : undefined;
      row.priorUsage ??= own?.prior.get(row.sessionId);
      if (!previous && row.status === 'running') {
        row.reservedCost = reservation
          ? budgetReservation({
              ...reservation,
              pricing: row.pricing,
            })
          : undefined;
        const limits = run?.options?.budget;
        if (group && limits && (limits.maxRequests !== undefined || limits.maxCostUsd !== undefined)) {
          const allocation = group.ledger.allocation();
          const untracked = [...group.runs.values()].some((member) => member.prior.size > 0);
          let reason: string | undefined;
          if (untracked || (limits.maxCostUsd !== undefined && allocation.unknownCost))
            reason = 'Earlier usage has no reliable reservation. Its unknown spend cannot be released to admit more work.';
          else if (limits.maxRequests !== undefined && allocation.requests >= limits.maxRequests)
            reason = 'The shared model-attempt budget was reached. Saved files, collaborator results and history are preserved.';
          else if (limits.maxCostUsd !== undefined && row.reservedCost === undefined)
            reason = 'A dollar budget requires configured input/output prices and a bounded single-request backend. Native turns do not currently expose that bound. No request was dispatched.';
          else if (limits.maxCostUsd !== undefined && allocation.allocatedCost! + row.reservedCost! > limits.maxCostUsd)
            reason = 'The next request would exceed the shared dollar budget after reserving unknown and active usage. Saved work is preserved.';

          if (reason) {
            await this.save({
              ...row,
              status: 'failed',
              outcome: 'not-dispatched',
              errorCode: 'WORK_BUDGET_EXHAUSTED',
              finishedAt: new Date().toISOString(),
              reservedCost: 0,
            }, previous, group, own);
            throw new ProviderFailure('WORK_BUDGET_EXHAUSTED', reason, {
              outcome: 'not-dispatched',
            });
          }
        }
      }

      await this.save(row, previous, group, own);
    });
  }

  private async save(row: UsageAttempt, previous: UsageAttempt | undefined, group?: WorkUsage, own?: RunUsage): Promise<void> {
    await this.input.store.save(row);
    for (const ledger of [own?.ledger, group?.ledger]) {
      if (previous)
        ledger?.add(previous, -1);

      ledger?.add(row);
    }
    this.input.events.publish({
      type: 'usage.updated',
      data: { runId: row.runId, sessionId: row.sessionId },
    });
  }

  private async workUsage(run: Run): Promise<WorkUsage> {
    let lineage = this.lineages.get(run.id);
    if (!lineage) {
      const ancestors: Run[] = [];
      const seen = new Set<string>();
      for (let current: Run | undefined = run; current && !seen.has(current.id); current = current.previousRunId
        ? await this.input.runs.get({
            id: current.previousRunId,
          })
        : undefined) {
        seen.add(current.id);
        ancestors.push(current);
      }
      const root = ancestors.at(-1)!;
      lineage = { rootId: run.budgetRootId ?? root.budgetRootId ?? root.id, ids: ancestors.map((member) => member.id) };
      this.lineages.set(run.id, lineage);
    }

    const { rootId } = lineage;
    const cached = this.groups.get(rootId);
    if (cached?.runs.has(run.id))
      return cached;

    const group = cached ?? { ledger: new UsageLedger(), runs: new Map<string, RunUsage>() };
    // This service owns all attempt writes. A new member refreshes indexed membership once.
    const siblings = this.input.runs.list
      ? await this.input.runs.list({
          budgetRootId: rootId,
        })
      : [];
    const members = new Set([rootId, ...lineage.ids, ...siblings.filter((member) => member.budgetRootId === rootId || member.id === rootId).map((member) => member.id)]);
    for (const id of members) {
      if (group.runs.has(id))
        continue;

      const rows = await this.list({
        runId: id,
      });
      const sessions = await this.input.sessions.list({
        runId: id,
      });
      const own: RunUsage = { ledger: new UsageLedger(), prior: new Map() };
      const tracked = new Set(rows.filter((row) => row.outcome !== 'not-dispatched').map((row) => row.sessionId));
      for (const row of rows)
        if (row.priorUsage && !own.prior.has(row.sessionId))
          own.prior.set(row.sessionId, row.priorUsage);
      for (const session of sessions)
        if (session.usage && !tracked.has(session.id) && !own.prior.has(session.id))
          own.prior.set(session.id, structuredClone(session.usage));
      for (const row of rows) {
        own.ledger.add(row);
        group.ledger.add(row);
      }
      group.runs.set(id, own);
    }
    this.groups.set(rootId, group);
    return group;
  }

  /** Raw attempts remain available for audit independently of the cached view. */
  async list(input: { runId: string }): Promise<UsageAttempt[]> {
    return this.input.store.list({
      where: { runId: input.runId },
    });
  }

  /** Aggregates run snapshots; no historical attempt scan is needed after initialization. */
  async summary(input: { runId: string; includePrevious?: boolean }): Promise<UsageSummary> {
    return this.mutate(async () => {
      const runIds: string[] = [];
      const summary: UsageSummary = { runIds, usage: {}, attempts: 0, unknownAttempts: 0, untrackedSessions: 0, partial: false };
      const run = await this.input.runs.get({
        id: input.runId,
      });
      const group = run ? await this.workUsage(run) : undefined;
      for (let current = run; current && !runIds.includes(current.id); current = input.includePrevious && current.previousRunId
        ? await this.input.runs.get({
            id: current.previousRunId,
          })
        : undefined) {
        runIds.push(current.id);
        const ownGroup = current.id === run?.id ? group! : await this.workUsage(current);
        const own = ownGroup.runs.get(current.id)!;
        const totals = own.ledger.totals();
        summary.attempts += totals.attempts;
        summary.unknownAttempts += totals.unknownAttempts;
        summary.untrackedSessions += own.prior.size;
        summary.partial ||= totals.partial || own.prior.size > 0;
        if (totals.estimatedCost !== undefined)
          summary.estimatedCost = (summary.estimatedCost ?? 0) + totals.estimatedCost;

        for (const usage of [totals.usage, ...own.prior.values()])
          for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const)
            if (usage[field] !== undefined)
              summary.usage[field] = (summary.usage[field] ?? 0) + usage[field];
      }
      if (run?.options?.budget && group) {
        const untracked = [...group.runs.values()].some((member) => member.prior.size > 0);
        summary.budget = { limits: structuredClone(run.options.budget), ...group.ledger.allocation(), ...(untracked ? { allocatedCost: undefined, unknownCost: true } : {}) };
      }

      return summary;
    });
  }

  private mutate<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.mutations.then(work);
    this.mutations = pending.then(() => {}, () => {});
    return pending;
  }
}
