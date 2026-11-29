import type { ModelTiming, ModelUsage } from '../../agent/contracts/model.ts';
import type { WorkBudget } from './preset.ts';

/** User-supplied USD prices per million tokens. Missing prices remain unknown. */
export interface ModelPricing {
  inputPerMillion?: number;
  cachedInputPerMillion?: number;
  cacheWriteInputPerMillion?: number;
  outputPerMillion?: number;
}

/** One observed transport attempt, with immutable model and price identity. */
export interface UsageAttempt {
  id: string;
  requestId: string;
  attempt: number;
  sessionId: string;
  runId?: string;
  modelId: string;
  model: string;
  revision: string;
  scope: 'prompt' | 'native-turn' | 'unknown';
  pricing?: ModelPricing;
  reservedCost?: number;
  /** Unmetered usage observed before this session entered the attempt ledger. */
  priorUsage?: ModelUsage;
  context?: { bytes: number; historyMessages: number; messages: number; density: number; compacted: boolean; toolsHash: string; schemaHash: string; prefixHash: string };
  status: 'running' | 'completed' | 'failed';
  createdAt: string;
  finishedAt?: string;
  usage?: ModelUsage;
  timing?: ModelTiming;
  errorCode?: string;
  outcome?: 'not-dispatched' | 'rejected' | 'unknown';
}

/** Shared admitted attempts and cost allocation; held funds are not available for another request. */
export interface WorkBudgetStatus {
  limits: WorkBudget;
  requests: number;
  allocatedCost?: number;
  heldCost: number;
  unknownCost: boolean;
}

/** Known reported quantities across this run and optionally its predecessors. */
export interface UsageSummary {
  runIds: string[];
  usage: ModelUsage;
  attempts: number;
  unknownAttempts: number;
  untrackedSessions: number;
  estimatedCost?: number;
  partial: boolean;
  budget?: WorkBudgetStatus;
}

/** Usage is persisted independently of diagnostic events and current model settings. */
export interface Usage {
  record(attempt: UsageAttempt, reservation?: { inputTokens: number; outputTokens: number; bounded: boolean }): Promise<void>;
  list(input: { runId: string }): Promise<UsageAttempt[]>;
  summary(input: { runId: string; includePrevious?: boolean }): Promise<UsageSummary>;
}
