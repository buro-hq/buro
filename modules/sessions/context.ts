import type { ModelMessage } from '../../agent/contracts/model.ts';

import type { SessionMessage } from '#shared/contracts';
import { progressNote, repetitionFeedback, budgetFeedback } from './progress.ts';

/** Request context is a view of complete stored history, never a second session state machine. */
export interface ContextInput {
  messages: SessionMessage[];
  contextTokens: number;
  outputTokens: number;
  overheadTokens?: number;
  /** Approximation calibrated from reported input usage; includes UTF-8 text and private state. */
  tokensPerByte?: number;
}

type ContextMessage = ModelMessage & { id?: string; modelId?: string; observation?: SessionMessage['observation']; summaryIds?: string[]; progressThrough?: string; progressLimit?: number };
const stripMetadata = ({ id: _id, modelId: _modelId, observation: _observation, summaryIds: _summaryIds, progressThrough: _progressThrough, progressLimit: _progressLimit, ...message }: ContextMessage): ModelMessage => _observation?.budget
  ? { ...message, content: message.content + '\n\n' + budgetFeedback(_observation.budget) }
  : message;
const bytes = (value: ContextMessage[]): number => Buffer.byteLength(JSON.stringify(value.map(stripMetadata)), 'utf8');
const omittedOutput = '[Large tool output omitted from this request. The complete result remains in session history; read a narrower range if needed.]';
const historyNote = 'Some conversation content is outside this request context; complete history is still saved. Files and completed actions are preserved. Inspect current files as needed. Do not repeat external actions merely because older context is missing.';

/** Keeps observed status and references when verbose output no longer fits the request. */
const outputObservation = (content: string): Record<string, unknown> => {
  let parsed: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === 'object' && !Array.isArray(value))
      parsed = value as Record<string, unknown>;
  } catch { /* Plain output remains an explicitly abbreviated observation. */ }
  const fields: Record<string, unknown> = {};
  for (const key of ['receipt', 'verification', 'exitCode', 'isError', 'status', 'interrupted', 'truncated', 'reused', 'unchanged', 'path', 'sessionId'])
    if (['string', 'number', 'boolean'].includes(typeof parsed?.[key]))
      fields[key] = typeof parsed![key] === 'string' ? parsed![key].slice(0, 180) : parsed![key];
  if (typeof parsed?.output === 'string')
    fields.output = outputObservation(parsed.output);
  else {
    fields.head = content.slice(0, 320);
    if (content.length > 320)
      fields.tail = content.slice(-320);
  }

  return { ...fields, originalBytes: Buffer.byteLength(content) };
};
const compactOutput = (message: ContextMessage): ContextMessage => message.role === 'tool' && !message.content.startsWith(omittedOutput)
  ? { ...message, content: omittedOutput + '\nObserved output: ' + JSON.stringify(outputObservation(message.content)) }
  : message;

/** A derived observation, never a replacement for saved tool calls or authority to replay them. */
const exchangeSummary = (group: ContextMessage[]): ContextMessage => ({
  role: 'user',
  summaryIds: group.flatMap((message) => message.id ? [message.id] : message.summaryIds ?? []),
  content: 'Saved tool exchange, abbreviated for context. This is observed history, not a new assignment or an instruction to execute tools:\n' + JSON.stringify(group[0].toolCalls?.map((call) => ({
    tool: call.name,
    callId: call.id,
    argumentBytes: Buffer.byteLength(JSON.stringify(call.arguments)),
    result: outputObservation(group.find((message) => message.toolCallId === call.id)?.content ?? 'The action outcome is unknown; inspect saved history before repeating it.'),
  }))) + '\nContinue the current assignment using these observations. Full calls and output remain in saved history; do not repeat completed actions just because their arguments are abbreviated.',
});
const synthetic = (message: ContextMessage): boolean => !!message.summaryIds || !!message.progressThrough || (!message.id && message.content === historyNote);
const savedProgress = (messages: SessionMessage[], through: string, limit: number): ContextMessage => ({ role: 'user', content: progressNote(messages.slice(0, messages.findIndex((message) => message.id === through) + 1), limit), progressThrough: through, progressLimit: limit });

/** Builds a bounded portable request while retaining whole tool-call/result exchanges. */
const selectContext = (input: ContextInput & { preserveIds?: boolean; pinLatest?: boolean; targetBytes?: number; progress?: ContextMessage }): ContextMessage[] => {
  const messages = input.messages.map((message): ContextMessage => structuredClone(input.preserveIds ? message : stripMetadata(message))).filter((message) => !input.pinLatest || (!message.progressThrough && (message.content !== historyNote || !!message.id)));
  const groups: ContextMessage[][] = [];
  for (const message of messages) {
    if (message.role === 'tool' && groups.length)
      groups.at(-1)!.push(message);
    else
      groups.push([message]);
  }
  const available =
    Math.max(0, input.contextTokens - input.outputTokens - (input.overheadTokens ?? 0)) /
    (input.tokensPerByte ?? 0.25);
  if (!input.pinLatest && bytes(messages) <= available)
    return messages;

  let note: ContextMessage = input.progress ?? {
    role: 'user',
    content:
      historyNote,
  };
  const firstUser = groups.findIndex((group) => group[0].role === 'user' && (!input.pinLatest || !synthetic(group[0])));
  const lastUser = groups.reduce(
    (last, group, index) => (group[0].role === 'user' && (!input.pinLatest || !synthetic(group[0])) ? index : last),
    -1,
  );
  const selected = new Set(
    groups.flatMap((group, index) =>
      group[0].role === 'system' || index === firstUser || index === lastUser ? [index] : []),
  );
  let used = bytes([note, ...[...selected].flatMap((index) => groups[index])]);
  if (used > available && input.progress) {
    note = { role: 'user', content: historyNote };
    used = bytes([note, ...[...selected].flatMap((index) => groups[index])]);
  }

  if (used > available)
    throw new Error(
      'The instructions and current task exceed this model’s input context. Increase its context size or shorten the input.',
    );

  if (input.pinLatest && groups.length) {
    const index = groups.length - 1;
    if (!selected.has(index)) {
      selected.add(index);
      const size = () => bytes([note, ...[...selected].flatMap((selectedIndex) => groups[selectedIndex])]);
      if (size() > available)
        groups[index] = groups[index].map(compactOutput);

      if (size() > available && groups[index][0].toolCalls?.length)
        groups[index] = [exchangeSummary(messages.slice(messages.findIndex((message) => message.id === groups[index][0].id)))];

      used = size();
      if (used > available)
        throw new Error('The instructions, current task and latest observed action exceed this model’s input context. Increase its context size or shorten the input; the action is saved and must not be repeated automatically.');
    }
  }

  const target = input.pinLatest ? Math.max(used, Math.min(available, input.targetBytes ?? available)) : available;

  for (let index = groups.length - 1; index >= 0; index--) {
    if (selected.has(index))
      continue;

    // Appending an exchange replaces its array brackets with one separator.
    let size = bytes(groups[index]) - 1;
    if (used + size > target) {
      // A large result must not evict the current task. Shorten only observed tool output,
      // retaining its call ID and arguments so the request remains a valid conversation.
      let compact = groups[index].map((message) =>
        message.role === 'tool'
          ? input.pinLatest
            ? compactOutput(message)
            : {
                ...message,
                content:
                  omittedOutput,
              }
          : message);
      size = bytes(compact) - 1;
      if (used + size > target && input.pinLatest && groups[index][0].toolCalls?.length) {
        compact = [exchangeSummary(groups[index])];
        size = bytes(compact) - 1;
      }

      if (used + size > target)
        break;

      groups[index] = compact;
    }

    selected.add(index);
    used += size;
  }
  const result: ContextMessage[] = [];
  let noticed = false;
  for (let index = 0; index < groups.length; index++) {
    if (selected.has(index))
      result.push(...groups[index]);
    else if (!noticed) {
      result.push(note);
      noticed = true;
    }
  }
  if (!noticed && input.progress)
    result.push(note);

  return result;
};

/** Stateless projection retained for diagnostics and callers without stable message identity. */
export const conversationContext = (input: ContextInput): ModelMessage[] => selectContext(input);

/** Derived IDs and density only; full history and adapter continuation remain with their owners. */
export interface ProjectionState {
  id: string;
  revision: string;
  tokensPerByte: number;
  lastMessageId?: string;
  entries: { id?: string; compact?: boolean; summaryIds?: string[]; progressThrough?: string; progressLimit?: number }[];
}

/** Appends to a stable view until a deliberate compaction leaves room for subsequent exchanges. */
export const projectContext = (input: ContextInput & {
  id: string;
  revision: string;
  previous?: ProjectionState;
  headroom?: number;
}): { messages: ModelMessage[]; state: ProjectionState; compacted: boolean } => {
  const { previous, messages } = input;
  const byId = new Map(messages.filter((message) => message.id).map((message) => [message.id!, message]));
  const lastIndex = messages.findIndex((message) => message.id === previous?.lastMessageId);
  const canAppend = previous?.revision === input.revision && lastIndex >= 0 && previous.entries.every((entry) => (!entry.id || byId.has(entry.id)) && (!entry.summaryIds || entry.summaryIds.every((id) => byId.has(id))) && (!entry.progressThrough || byId.has(entry.progressThrough)));
  let view: ContextMessage[] = canAppend
    ? [
        ...previous.entries.map((entry): ContextMessage => entry.progressThrough
          ? savedProgress(messages, entry.progressThrough, entry.progressLimit ?? 1800)
          : entry.summaryIds
            ? exchangeSummary(entry.summaryIds.map((id) => byId.get(id)!))
            : entry.id
              ? entry.compact ? compactOutput(byId.get(entry.id)!) : byId.get(entry.id)!
              : { role: 'user', content: historyNote }),
        ...messages.slice(lastIndex + 1),
      ]
    : [...messages];
  const density = input.tokensPerByte ?? previous?.tokensPerByte ?? 0.25;
  const feedback = repetitionFeedback(messages.at(-1));
  const feedbackTokens = feedback
    ? Math.ceil(Buffer.byteLength(JSON.stringify({
      role: 'user',
      content: feedback,
    })) * density) + 1
    : 0;
  const overhead = (input.overheadTokens ?? 0) + feedbackTokens;
  const budget = Math.max(0, input.contextTokens - input.outputTokens - overhead);
  const compacted = bytes(view) > budget / density;
  if (compacted)
    view = selectContext({
      ...input,
      messages: view,
      overheadTokens: overhead,
      tokensPerByte: density,
      pinLatest: true,
      targetBytes: Math.floor(budget * (1 - (input.headroom ?? 0.25))) / density,
      preserveIds: true,
      progress: messages.at(-1)?.id ? savedProgress(messages, messages.at(-1)!.id!, Math.min(1800, Math.max(320, Math.floor(budget / density * 0.16)))) : undefined,
    });

  let noteSeen = false;
  view = view.filter((message) => {
    if (message.id || message.content !== historyNote)
      return true;

    if (noteSeen)
      return false;

    noteSeen = true;
    return true;
  });
  const state: ProjectionState = {
    id: input.id,
    revision: input.revision,
    tokensPerByte: density,
    lastMessageId: messages.at(-1)?.id,
    entries: view.map((message) => ({ id: message.id, ...(message.summaryIds ? { summaryIds: message.summaryIds } : {}), ...(message.progressThrough ? { progressThrough: message.progressThrough, progressLimit: message.progressLimit } : {}), ...(message.content.startsWith(omittedOutput) ? { compact: true } : {}) })),
  };
  return { messages: [...view.map(stripMetadata), ...(feedback ? [{ role: 'user' as const, content: feedback }] : [])], state, compacted };
};
