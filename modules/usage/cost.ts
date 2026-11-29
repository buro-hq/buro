import type { ModelPricing } from '#shared/contracts';
import type { ModelUsage } from '../../agent/contracts/model.ts';

/** Prices only known, disjoint token buckets; missing partitions and prices remain partial. */
export const usageCost = (input: { usage?: ModelUsage; pricing?: ModelPricing }): { value?: number; partial: boolean } => {
  const { usage, pricing } = input;
  if (!usage || !pricing)
    return { partial: true };

  let value = 0;
  let priced = false;
  let partial = false;
  const add = (tokens: number | undefined, rate: number | undefined): void => {
    if (tokens === 0)
      return;

    if (tokens === undefined || rate === undefined) {
      partial = true;
      return;
    }

    value += tokens * rate / 1e6;
    priced = true;
  };
  const cached = usage.cachedInputTokens;
  const written = usage.cacheWriteInputTokens;
  const readRate = pricing.cachedInputPerMillion ?? pricing.inputPerMillion;
  const unknownReadSplit = cached === undefined && readRate !== pricing.inputPerMillion;
  const unknownWriteSplit = written === undefined && pricing.cacheWriteInputPerMillion !== undefined;
  const invalidSplit = usage.inputTokens !== undefined && (cached ?? 0) + (written ?? 0) > usage.inputTokens;
  if (unknownReadSplit || unknownWriteSplit || invalidSplit)
    partial = true;
  else {
    add(usage.inputTokens === undefined ? undefined : usage.inputTokens - (cached ?? 0) - (written ?? 0), pricing.inputPerMillion);
    add(cached ?? 0, readRate);
    add(written ?? 0, pricing.cacheWriteInputPerMillion);
  }

  add(usage.outputTokens, pricing.outputPerMillion);
  const allZero = usage.inputTokens === 0 && usage.outputTokens === 0;
  return { ...(priced || allZero ? { value } : {}), partial };
};
