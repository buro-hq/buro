import { OpenAICompatibleProvider } from '../../agent/providers/openai-compatible.ts';
import { OllamaProvider } from '../../agent/providers/ollama.ts';
import { DeepSeekProvider } from '../../agent/providers/deepseek.ts';
import { z } from 'zod';
import type { RequestLimiter } from '../../agent/providers/http.ts';
import type { ModelTransport } from './model-configuration.ts';
import { ModelBackend } from '../engines/model-backend.ts';
import { CodexBackend } from '../engines/codex-backend.ts';

const nativeOptions = z.strictObject({
  processReuse: z.boolean().default(true).describe('Reuse native process'),
  threadReuse: z.boolean().default(false).describe('Reuse native conversation'),
});

/** Supplies the existing portable transports; callers can register additional implementations. */
export const modelTransports = (
  input: { fetch?: typeof fetch; privatePaths?: string[] } = {},
): ModelTransport[] => {
  const request = input.fetch ?? fetch;
  // Application admission owns connection/resource limits; standalone SDK providers keep their defaults.
  const gate: RequestLimiter = { run: (_signal, action) => action() };
  return [
    {
      id: 'openai-compatible',
      reuseOnMetadataEdit: true,
      name: 'OpenAI compatible',
      defaultCapacity: (configuration) => configuration.local ? 1 : 2,
      create({ configuration: config, apiKey }) {
        return new ModelBackend({
          retries: config.retries,
          provider: new OpenAICompatibleProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            apiKey: apiKey ? () => apiKey : undefined,
            gate,
            enableThinking: config.local ? config.thinking : undefined,
            reasoningEffort: config.reasoningEffort,
            reasoningBudgetTokens: config.reasoningBudgetTokens,
            sampling: config.sampling,
          }),
        });
      },
    },
    {
      id: 'ollama',
      reuseOnMetadataEdit: true,
      name: 'Ollama',
      defaultCapacity: () => 1,
      create({ configuration: config }) {
        return new ModelBackend({
          retries: config.retries,
          provider: new OllamaProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            gate,
            think: config.thinking,
            sampling: config.sampling,
          }),
        });
      },
    },
    {
      id: 'codex',
      reuseOnMetadataEdit: true,
      name: 'Codex',
      optionsSchema: z.toJSONSchema(nativeOptions),
      normalize(configuration) {
        // Only persisted native connections use the old root fields; the public API accepts options.
        const { nativeProcessReuse, nativeThreadReuse, endpoint: _endpoint, ...current } = configuration as typeof configuration & { nativeProcessReuse?: boolean; nativeThreadReuse?: boolean };
        const parsed = nativeOptions.safeParse(current.options ?? { processReuse: nativeProcessReuse, threadReuse: nativeThreadReuse });
        if (!parsed.success)
          return { ok: false, error: 'Invalid native reuse options.' };

        return { ok: true, configuration: { ...current, options: parsed.data } };
      },
      create({ configuration: config, apiKey }) {
        return new CodexBackend({
          id: config.id,
          revision: config.revision,
          apiKey,
          reasoningEffort: config.reasoningEffort,
          capacity: config.capacity,
          requestGate: gate,
          reuseProcess: config.options?.processReuse !== false,
          reuseThread: config.options?.threadReuse === true,
          privatePaths: input.privatePaths,
        });
      },
    },
    {
      id: 'deepseek',
      reuseOnMetadataEdit: true,
      name: 'DeepSeek',
      create({ configuration: config, apiKey }) {
        return new ModelBackend({
          retries: config.retries,
          provider: new DeepSeekProvider({
            id: config.id,
            revision: config.revision,
            local: config.local,
            endpoint: config.endpoint ?? '',
            fetch: request,
            apiKey: () => apiKey,
            gate,
            thinking: config.thinking === false ? 'disabled' : 'enabled',
            reasoningEffort: config.reasoningEffort,
            reasoningBudgetTokens: config.reasoningBudgetTokens,
            sampling: config.sampling,
          }),
        });
      },
    },
  ];
};
