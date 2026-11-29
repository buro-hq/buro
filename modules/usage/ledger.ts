import type { UsageAttempt } from '#shared/contracts';
import type { ModelUsage } from '../../agent/contracts/model.ts';
import { budgetAllocation, type BudgetAllocation } from './budget.ts';
import { usageCost } from './cost.ts';

/** Incremental reported totals, rebuilt once from durable attempts after restart. */
export interface UsageLedgerTotals {
  usage: ModelUsage;
  attempts: number;
  unknownAttempts: number;
  estimatedCost?: number;
  partial: boolean;
}

const fields = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const;

/** A replacement subtracts its prior contribution before applying the settled record. */
export class UsageLedger {
  private usage: ModelUsage = {};
  private present: ModelUsage = {};
  private attempts = 0;
  private unknownAttempts = 0;
  private cost = 0;
  private priced = 0;
  private partial = 0;
  private requests = 0;
  private allocatedCost = 0;
  private heldCost = 0;
  private unknownCost = 0;

  /** Applies only successfully persisted records; negative contributions remove an earlier version. */
  add(row: UsageAttempt, direction = 1): void {
    this.attempts += direction;
    this.unknownAttempts += direction * Number(!row.usage && row.outcome !== 'not-dispatched');
    for (const field of fields)
      if (row.usage?.[field] !== undefined) {
        this.usage[field] = (this.usage[field] ?? 0) + direction * row.usage[field];
        this.present[field] = (this.present[field] ?? 0) + direction;
      }

    const cost = row.outcome === 'not-dispatched' ? { value: 0, partial: false } : usageCost(row);
    this.cost += direction * (cost.value ?? 0);
    this.priced += direction * Number(cost.value !== undefined);
    this.partial += direction * Number(cost.partial);
    const allocation = budgetAllocation([row]);
    this.requests += direction * allocation.requests;
    this.allocatedCost += direction * (allocation.allocatedCost ?? 0);
    this.heldCost += direction * allocation.heldCost;
    this.unknownCost += direction * Number(allocation.unknownCost);
  }

  /** Returns a detached snapshot without enumerating attempts. */
  totals(): UsageLedgerTotals {
    return {
      usage: Object.fromEntries(fields.filter((field) => (this.present[field] ?? 0) > 0).map((field) => [field, this.usage[field]])),
      attempts: this.attempts,
      unknownAttempts: this.unknownAttempts,
      ...(this.priced ? { estimatedCost: this.cost } : {}),
      partial: this.partial > 0,
    };
  }

  /** Keeps unknown allocations separate from spend that has a reliable upper bound. */
  allocation(): BudgetAllocation {
    return { requests: this.requests, ...(this.unknownCost ? {} : { allocatedCost: this.allocatedCost }), heldCost: this.heldCost, unknownCost: this.unknownCost > 0 };
  }
}
