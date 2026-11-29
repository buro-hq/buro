import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The pinned llama.cpp server supports an assistant reasoning prefix; cloud APIs need not. */
export const llamaCppTransport = async ({ runtime, fetch }) => {
  const [{ ModelBackend }, { OpenAICompatibleProvider }] = await Promise.all([
    import(pathToFileURL(path.join(runtime, 'modules/engines/model-backend.ts')).href),
    import(pathToFileURL(path.join(runtime, 'agent/providers/openai-compatible.ts')).href),
  ]);
  class LlamaCppProvider extends OpenAICompatibleProvider {
    reasoningContinuation = 'assistant';
  }
  return {
    id: 'llama-cpp',
    name: 'Pinned native llama.cpp profile',
    defaultCapacity: () => 1,
    create({ configuration, apiKey }) {
      return new ModelBackend({
        retries: configuration.retries,
        provider: new LlamaCppProvider({
          id: configuration.id,
          revision: configuration.revision,
          local: true,
          endpoint: configuration.endpoint,
          fetch,
          apiKey: () => apiKey,
          enableThinking: configuration.thinking,
          sampling: configuration.sampling,
        }),
      });
    },
  };
};

/** Extracts only documented server counters, not generated text or private reasoning. */
export const llamaCppTiming = (body) => {
  let result;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]')
      continue;

    let chunk;
    try {
      chunk = JSON.parse(line.slice(6));
    } catch {
      continue;
    }
    const timing = chunk.timings;
    if (!timing)
      continue;

    const fields = Object.fromEntries(['cache_n', 'prompt_n', 'prompt_ms', 'predicted_n', 'predicted_ms'].filter((key) => typeof timing[key] === 'number' && Number.isFinite(timing[key]) && timing[key] >= 0).map((key) => [key, timing[key]]));
    if (Object.keys(fields).length)
      result = fields;
  }
  return result;
};
