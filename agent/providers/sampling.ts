import type { ModelSamplingSettings } from '../contracts/model.ts';

/** Projects explicitly supplied sampling settings to the provider wire names. */
export const samplingParameters = (settings?: ModelSamplingSettings): Record<string, number> => {
  const params: Record<string, number> = {};
  for (const [key, wire] of [
    ['temperature', 'temperature'],
    ['topP', 'top_p'],
    ['presencePenalty', 'presence_penalty'],
  ] as const) {
    const value = settings?.[key];
    if (value !== undefined)
      params[wire] = value;
  }
  return params;
};
