import type { ModelConfiguration, ModelConfigurationInput, ModelConfigurationResult, ModelConfigurationView, ModelDiscoveryInput, ModelDiscoveryResult, ModelTransportInfo } from '#shared/contracts';

import type { SessionBackend } from '#modules/engines';
import type { RecordStore } from '#modules/storage';

/** One atomic private record, never serialized into selectors or notifications. */
export interface ModelConnection {
  id: string;
  configuration: ModelConfiguration;
  apiKey?: string;
}

/** Transports can be registered by an extension without adding provider branches to sessions. */
export interface ModelTransport {
  id: string;
  name?: string;
  /** Allows retaining the existing backend for name, price or context-view edits only. */
  reuseOnMetadataEdit?: boolean;
  /** Declares provider-owned public settings for a generic editor. */
  optionsSchema?: Record<string, unknown>;
  /** Validates and normalizes effective settings, including migrations owned by this transport. */
  normalize?(configuration: ModelConfiguration): TransportConfigurationResult;
  /** Supplies a connection default; explicit capacity always takes precedence. */
  defaultCapacity?(configuration: ModelConfiguration): number;
  /** Constructs a transport with its own credential resolver. */
  create(input: { configuration: ModelConfiguration; apiKey?: string; purpose?: 'catalogue' }): SessionBackend;
}

/** An expected configuration rejection stays separate from an adapter construction failure. */
export interface TransportConfigurationResult {
  ok: boolean;
  configuration?: ModelConfiguration;
  error?: string;
}

/** Public configuration API, separate from inference routing. */
export interface ModelConfigurations {
  /** Lists registered implementations without constructing or contacting them. */
  transports(): ModelTransportInfo[];
  /** Reads safe settings. */
  list(): Promise<ModelConfigurationView[]>;
  /** Saves settings and optionally replaces a private credential. */
  save(input: ModelConfigurationInput): Promise<ModelConfigurationResult>;
  /** Queries available IDs without saving a connection or starting inference. */
  discover(input: ModelDiscoveryInput): Promise<ModelDiscoveryResult>;
  /** Selects the application default for new conversations. */
  select(input: { id: string }): Promise<boolean>;
  /** Removes settings and credentials without deleting historical conversations. */
  delete(input: { id: string }): Promise<void>;
  /** Cancels and joins pending catalogue requests before storage and native processes close. */
  close(): Promise<void>;
}

/** The model feature owns its private connection records. */
export interface ModelConnectionStore extends RecordStore<ModelConnection> {}
