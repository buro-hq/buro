import type { SessionMessage } from '#shared/contracts';
import type { ModelCompletion } from '../../agent/contracts/model.ts';
import type { SessionConversation } from './session.ts';

/** Makes saved history usable for a new turn without assuming an unrecorded action did or did not happen. */
export const settledHistory = (messages: SessionMessage[]): SessionMessage[] => {
  const history = structuredClone(messages);
  const result: SessionMessage[] = [];
  for (let index = 0; index < history.length; index++) {
    const message = history[index];
    if (message.role === 'tool')
      continue;

    result.push(message);
    if (!message.toolCalls?.length)
      continue;

    const observed = new Map<string | undefined, SessionMessage>();
    while (history[index + 1]?.role === 'tool') {
      const tool = history[++index];
      observed.set(tool.toolCallId, tool);
    }
    for (const call of message.toolCalls)
      result.push(
        observed.get(call.id) ?? {
          role: 'tool',
          toolCallId: call.id,
          toolName: call.name,
          content:
            'The earlier turn stopped before this action result was recorded. Its outcome is unknown. Inspect current files and activity before deciding what to do; do not automatically repeat this action.',
        },
      );
  }
  return result;
};

const reportedTokens = (input: { previous?: number; current?: number }): number | undefined => {
  const { previous, current } = input;
  const hasReportedUsage = previous !== undefined || current !== undefined;
  if (!hasReportedUsage)
    return undefined;

  return (previous ?? 0) + (current ?? 0);
};

/** Adds only portable response fields and accumulates the quantities actually reported. */
export const appendModelResponse = (input: {
  session: SessionConversation;
  response: ModelCompletion;
  messageId: string;
  modelId: string;
}): SessionConversation => {
  const { session, response } = input;
  const usage =
    session.usage || response.usage
      ? {
          inputTokens: reportedTokens({
            previous: session.usage?.inputTokens,
            current: response.usage?.inputTokens,
          }),
          outputTokens: reportedTokens({
            previous: session.usage?.outputTokens,
            current: response.usage?.outputTokens,
          }),
          cachedInputTokens: reportedTokens({
            previous: session.usage?.cachedInputTokens,
            current: response.usage?.cachedInputTokens,
          }),
          ...(session.usage?.cacheWriteInputTokens !== undefined || response.usage?.cacheWriteInputTokens !== undefined
            ? { cacheWriteInputTokens: reportedTokens({
                previous: session.usage?.cacheWriteInputTokens,
                current: response.usage?.cacheWriteInputTokens,
              }) }
            : {}),
        }
      : undefined;
  const { continuation: _continuation, ...message } = response.message;
  return {
    ...session,
    usage,
    messages: [
      ...session.messages,
      { ...structuredClone(message), id: input.messageId, modelId: input.modelId },
    ],
  };
};
