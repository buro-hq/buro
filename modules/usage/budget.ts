import type { ModelPricing, UsageAttempt, WorkBudget } from '#shared/contracts';
import { usageCost } from './cost.ts';

/** Work-wide spend includes settled cost and reservations retained for uncertain outcomes. */
export interface BudgetAllocation {
  requests: number;
  allocatedCost?: number;
  heldCost: number;
  unknownCost: boolean;
}

/** Unknown or active calls retain their reservations; known partial buckets cannot release them. */
export const budgetAllocation = (records: UsageAttempt[]): BudgetAllocation => {
  let allocatedCost = 0;
  let heldCost = 0;
  let unknownCost = false;
  const admitted = records.filter((record) => record.outcome !== 'not-dispatched');
  for (const record of admitted) {
    const cost = usageCost(record);
    if (record.status !== 'running' && !cost.partial && cost.value !== undefined)
      allocatedCost += cost.value;
    else if (record.reservedCost !== undefined) {
      const held = Math.max(record.reservedCost, cost.value ?? 0);
      allocatedCost += held;
      heldCost += held;
    } else
      unknownCost = true;
  }
  return { requests: admitted.length, ...(unknownCost ? {} : { allocatedCost }), heldCost, unknownCost };
};

/** Bounded HTTP estimates use the most expensive configured input bucket, before dispatch. */
export const budgetReservation = (input: { pricing?: ModelPricing; inputTokens: number; outputTokens: number; bounded: boolean }): number | undefined => {
  const { pricing } = input;
  if (!input.bounded || pricing?.inputPerMillion === undefined || pricing.outputPerMillion === undefined)
    return undefined;

  const rates = Object.values(pricing);
  if (rates.some((value) => !Number.isFinite(value) || value < 0))
    return undefined;

  return (input.inputTokens * Math.max(pricing.inputPerMillion, pricing.cachedInputPerMillion ?? 0, pricing.cacheWriteInputPerMillion ?? 0) + input.outputTokens * pricing.outputPerMillion) / 1e6;
};

export const validBudget = (budget: WorkBudget | undefined): boolean => !budget ||
  ((budget.maxRequests === undefined || (Number.isSafeInteger(budget.maxRequests) && budget.maxRequests > 0)) &&
    (budget.maxCostUsd === undefined || (Number.isFinite(budget.maxCostUsd) && budget.maxCostUsd > 0)));
