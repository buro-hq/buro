import type { ModelConfiguration } from '#shared/contracts';
import type { ModelTransport, TransportConfigurationResult } from './connection.ts';

/** Uses one effective configuration for persistence, compatibility and backend construction. */
export const normalizeConfiguration = (input: { configuration: ModelConfiguration; transport: ModelTransport }): TransportConfigurationResult => {
  if (input.transport.normalize)
    return input.transport.normalize(structuredClone(input.configuration));

  const { options, ...configuration } = input.configuration;
  if (options && Object.keys(options).length)
    return { ok: false, error: 'This transport does not declare custom options.' };

  return { ok: true, configuration };
};

const ordered = (value: unknown): unknown => Array.isArray(value)
  ? value.map(ordered)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)]))
    : value;

/** Object key order is irrelevant; array order and actual configuration values remain significant. */
export const configurationKey = (configuration: object): string => JSON.stringify(ordered(configuration));
