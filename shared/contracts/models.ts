import type { AvailableModel, ModelSamplingSettings } from '../../agent/contracts/model.ts';
import type { ModelPricing } from './usage.ts';
/** Public transport metadata contains configuration schema, never credentials or executable code. */
export interface ModelTransportInfo {
  id: string;
  name: string;
  optionsSchema?: Record<string, unknown>;
}

/** Public settings for one application-wide model connection. */
export interface ModelConfiguration {
  id: string;
  name: string;
  transport: string;
  endpoint?: string;
  model: string;
  contextTokens: number;
  outputTokens: number;
  local: boolean;
  thinking?: boolean;
  reasoningEffort?: string;
  reasoningBudgetTokens?: number;
  sampling?: ModelSamplingSettings;
  capacity?: number;
  resourceGroup?: string;
  resourceCapacity?: number;
  contextHeadroom?: number;
  options?: Record<string, unknown>;
  retries?: number;
  pricing?: ModelPricing;
  revision: string;
}

/** Safe connection metadata, including availability without credentials. */
export interface ModelConfigurationView extends ModelConfiguration {
  hasApiKey: boolean;
  available: boolean;
}

/** Omitted fields retain saved values; null clears an optional provider setting. */
export type ModelConfigurationDraft = Partial<
  Omit<
    ModelConfiguration,
    'revision' | 'capacity' | 'retries' | 'reasoningEffort' | 'reasoningBudgetTokens' | 'sampling' | 'pricing' | 'resourceGroup' | 'resourceCapacity' | 'contextHeadroom' | 'options'
  >
> & {
  capacity?: number | null;
  retries?: number | null;
  reasoningEffort?: string | null;
  reasoningBudgetTokens?: number | null;
  sampling?: ModelSamplingSettings | null;
  pricing?: ModelPricing | null;
  resourceGroup?: string | null;
  resourceCapacity?: number | null;
  contextHeadroom?: number | null;
  options?: Record<string, unknown> | null;
};

/** Editable connection settings with working defaults. */
export interface ModelConfigurationInput {
  configuration: ModelConfigurationDraft & Pick<ModelConfiguration, 'name' | 'transport' | 'model'>;
  apiKey?: string | null;
  default?: boolean;
}

/** A configuration error is ordinary feedback, not an application crash. */
export interface ModelConfigurationResult {
  ok: boolean;
  configuration?: ModelConfigurationView;
  error?: string;
}

/** Discovery can use an unsaved connection, preserving credentials of an existing one when omitted. */
export interface ModelDiscoveryInput {
  configuration: ModelConfigurationDraft & Pick<ModelConfiguration, 'transport'>;
  apiKey?: string | null;
}

/** An unavailable catalogue does not prevent entering a model ID manually. */
export interface ModelDiscoveryResult {
  ok: boolean;
  models?: AvailableModel[];
  error?: string;
}

/** Public metadata without transports or credential resolvers. */
export interface ModelInfo {
  id: string;
  name: string;
  backendId: string;
  model: string;
  contextTokens: number;
  outputTokens: number;
}
