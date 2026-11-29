import { OpenAICompatibleProvider } from '../../agent/providers/openai-compatible.ts';
import { OllamaProvider } from '../../agent/providers/ollama.ts';
import { DeepSeekProvider } from '../../agent/providers/deepseek.ts';
import { RequestGate, type RequestLimiter } from '../../agent/providers/http.ts';
import type { SessionBackend } from '../engines/backend.ts';
import type { ModelConfiguration, ModelTransport } from './model-configuration.ts';
import { ModelBackend } from '../engines/model-backend.ts';
import { CodexBackend } from '../engines/codex-backend.ts';

/** Supplies the existing portable transports; callers can register additional implementations. */
export const modelTransports = (
  input: { fetch?: typeof fetch; privatePaths?: string[] } = {},
): ModelTransport[] => {
  const request = input.fetch ?? fetch;
  const resources = new Map<string, RequestGate>();
  const connections = new Map<string, RequestGate>();
  const resourceGate = (config: ModelConfiguration): RequestGate | undefined => {
    if (!config.resourceGroup)
      return undefined;

    let gate = resources.get(config.resourceGroup);
    if (!gate) {
      gate = new RequestGate(config.resourceCapacity ?? 1);
      resources.set(config.resourceGroup, gate);
    } else if (config.resourceCapacity !== undefined)
      gate.setCapacity(config.resourceCapacity);

    return gate;
  };
  const admission = (config: ModelConfiguration, purpose?: 'catalogue'): { gate: RequestLimiter; bind<T extends SessionBackend>(backend: T): T & { activate(): void } } => {
    const localCapacity = config.transport === 'ollama' || (config.transport === 'openai-compatible' && config.local);
    const capacity = config.capacity ?? (localCapacity ? 1 : 2);
    // Validate without changing gates owned by already active connections.
    const fresh = new RequestGate(capacity);
    if (config.resourceCapacity !== undefined)
      new RequestGate(config.resourceCapacity);

    let connection = fresh;
    let resource: RequestGate | undefined;
    let active = false;
    const activate = (): void => {
      if (active || purpose === 'catalogue')
        return;

      connection = connections.get(config.id) ?? fresh;
      connections.set(config.id, connection);
      connection.setCapacity(capacity);
      resource = resourceGate(config);
      active = true;
    };
    return {
      gate: { run<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
        activate();
        return connection.run(signal, () => resource ? resource.run(signal, action) : action());
      } },
      bind<T extends SessionBackend>(backend: T): T & { activate(): void } {
        return Object.assign(backend, {
          activate,
        });
      },
    };
  };
  return [
    {
      id: 'openai-compatible',
      reuseOnMetadataEdit: true,
      name: 'OpenAI compatible',
      create({ configuration: config, apiKey, purpose }) {
        const access = admission(config, purpose);
        return access.bind(new ModelBackend({
          retries: config.retries,
          provider: new OpenAICompatibleProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            apiKey: apiKey ? () => apiKey : undefined,
            gate: access.gate,
            enableThinking: config.local ? config.thinking : undefined,
            reasoningEffort: config.reasoningEffort,
            reasoningBudgetTokens: config.reasoningBudgetTokens,
            sampling: config.sampling,
          }),
        }));
      },
    },
    {
      id: 'ollama',
      reuseOnMetadataEdit: true,
      name: 'Ollama',
      create({ configuration: config, purpose }) {
        const access = admission(config, purpose);
        return access.bind(new ModelBackend({
          retries: config.retries,
          provider: new OllamaProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            gate: access.gate,
            think: config.thinking,
            sampling: config.sampling,
          }),
        }));
      },
    },
    {
      id: 'codex',
      reuseOnMetadataEdit: true,
      name: 'Codex',
      create({ configuration: config, apiKey, purpose }) {
        const access = admission(config, purpose);
        return access.bind(new CodexBackend({
          id: config.id,
          revision: config.revision,
          apiKey,
          reasoningEffort: config.reasoningEffort,
          capacity: config.capacity,
          requestGate: access.gate,
          reuseProcess: config.nativeProcessReuse ?? true,
          reuseThread: config.nativeThreadReuse,
          privatePaths: input.privatePaths,
        }));
      },
    },
    {
      id: 'deepseek',
      reuseOnMetadataEdit: true,
      name: 'DeepSeek',
      create({ configuration: config, apiKey, purpose }) {
        const access = admission(config, purpose);
        return access.bind(new ModelBackend({
          retries: config.retries,
          provider: new DeepSeekProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            apiKey: () => apiKey,
            gate: access.gate,
            thinking: config.thinking === false ? 'disabled' : 'enabled',
            reasoningEffort: config.reasoningEffort,
            reasoningBudgetTokens: config.reasoningBudgetTokens,
            sampling: config.sampling,
          }),
        }));
      },
    },
  ];
};
