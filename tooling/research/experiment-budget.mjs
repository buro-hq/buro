import { usageCost } from '../../modules/usage/cost.ts';

/** A research-only allowance. Unknown dispatched usage retains its full reservation. */
export class ExperimentBudget {
  constructor({ usd, maxRequests, rates }) {
    if (!Number.isFinite(usd) || usd <= 0 || !Number.isSafeInteger(maxRequests) || maxRequests <= 0)
      throw new Error('Positive finite USD and physical-request allowances are required.');

    if (['inputPerMillion', 'outputPerMillion'].some((key) => !Number.isFinite(rates?.[key]) || rates[key] < 0))
      throw new Error('Explicit nonnegative input/output upper-bound rates are required.');

    for (const value of Object.values(rates))
      if (!Number.isFinite(value) || value < 0)
        throw new Error('Every supplied rate must be finite and nonnegative.');
    this.usd = usd;
    this.maxRequests = maxRequests;
    this.rates = rates;
    this.requests = [];
  }

  get allocatedUsd() { return this.requests.reduce((sum, row) => sum + (row.settledUsd ?? row.reservedUsd), 0); }

  reserve({ bytes, outputTokens, contextTokens, ...identity }) {
    if (![bytes, outputTokens, contextTokens].every((value) => Number.isSafeInteger(value) && value > 0))
      throw new Error('Explicit request size and token allowances are required.');

    const inputRate = Math.max(this.rates.inputPerMillion, this.rates.cachedInputPerMillion ?? 0, this.rates.cacheWriteInputPerMillion ?? 0);
    const reservedUsd = (Math.max(bytes + 8192, contextTokens) * inputRate + outputTokens * this.rates.outputPerMillion) / 1e6;
    if (this.requests.length >= this.maxRequests)
      throw new Error('Local experiment physical request allowance reached before HTTP dispatch.');

    if (this.allocatedUsd + reservedUsd > this.usd)
      throw new Error('Local experiment spending allowance reached before HTTP dispatch.');

    const row = { ...identity, bytes, reservedUsd, sentAt: new Date().toISOString(), status: 'running' };
    this.requests.push(row);
    return row;
  }

  settle(row, usage) {
    row.usage = usage;
    const cost = usageCost({
      usage,
      pricing: this.rates,
    });
    if (!cost.partial && cost.value !== undefined)
      row.settledUsd = cost.value;
  }

  report() {
    return {
      budgetUsd: this.usd,
      maxPhysicalRequests: this.maxRequests,
      physicalRequests: this.requests.length,
      allocatedUsdAtUpperRates: this.allocatedUsd,
      knownUsdAtUpperRates: this.requests.reduce((sum, row) => sum + (row.settledUsd ?? 0), 0),
      unknownUsageRequests: this.requests.filter((row) => row.settledUsd === undefined).length,
    };
  }
}
