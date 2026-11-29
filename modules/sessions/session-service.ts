import type { Usage, UsageAttempt } from '#shared/contracts';
import type { BackendAttempt } from '../engines/backend.ts';
import { isProviderFailure } from '../../agent/contracts/provider-errors.ts';
import { randomUUID, createHash } from 'node:crypto';
import { sessionInstructions } from './instructions.ts';
import { WorkspaceEvidence, observationHash, repeatedObservation } from './observations.ts';
import type { ModelCompletion, ModelToolCall, ModelMessage } from '../../agent/contracts/model.ts';
import type { Notifications } from '../events/notifications.ts';
import type { Models } from '../models/model.ts';
import type { ToolContext, Tools, ToolResult } from '../tools/tool.ts';
import type { ActivityHistory } from './activity.ts';
import { projectContext, type ProjectionState } from './context.ts';
import type { RecordStore } from '../storage/record-store.ts';
import { settledHistory } from './history.ts';
import { compactToolResult, type ReceiptStore } from './receipts.ts';
import type {
  Session,
  SessionConversation,
  SessionHistory,
  SessionHistoryQuery,
  SessionInput,
  SessionResult,
  SessionStore,
  SessionTurn,
  Sessions,
  SessionWaitResult,
  SessionMessage,
} from './session.ts';

interface ActiveSession {
  controller: AbortController;
  modelId?: string;
  settled: Promise<void>;
  waitingFor?: string;
  savedMessages: number;
}

const latestAssistant = (messages: SessionMessage[]): SessionMessage | undefined => {
  for (let index = messages.length - 1; index >= 0; index--)
    if (messages[index].role === 'assistant')
      return messages[index];

  return undefined;
};

const reportedTokens = (input: { previous?: number; current?: number }): number | undefined => {
  const { previous, current } = input;
  const hasReportedUsage = previous !== undefined || current !== undefined;
  if (!hasReportedUsage)
    return undefined;

  return (previous ?? 0) + (current ?? 0);
};

/** Runs one common model/tool loop for any task and any agent description. */
export class SessionService implements Sessions {
  private store: SessionStore;
  private models: Models;
  private tools: Tools;
  private activity: ActivityHistory;
  private events: Notifications;
  private receipts?: ReceiptStore;
  private usage?: Usage;
  private projections?: RecordStore<ProjectionState>;
  private projectionCache = new Map<string, ProjectionState>();
  private active = new Map<string, ActiveSession>();
  private evidence?: WorkspaceEvidence;

  /** Connects the module's own store to public model, tool and notification interfaces. */
  constructor(input: {
    store: SessionStore;
    models: Models;
    tools: Tools;
    activity: ActivityHistory;
    events: Notifications;
    receipts?: ReceiptStore;
    usage?: Usage;
    projections?: RecordStore<ProjectionState>;
    workspaceState?: (workspace: string, signal: AbortSignal) => Promise<string | undefined>;
  }) {
    this.store = input.store;
    this.models = input.models;
    this.tools = input.tools;
    this.activity = input.activity;
    this.events = input.events;
    this.receipts = input.receipts;
    this.usage = input.usage;
    this.projections = input.projections;
    if (input.workspaceState)
      this.evidence = new WorkspaceEvidence(input.workspaceState);
  }

  /** Creates a portable session without dispatching inference. */
  async create(input: SessionInput = {}): Promise<SessionResult> {
    const model = this.models.get({
      id: input.modelId,
    });
    if (!model)
      return { ok: false, sessionId: '', error: 'Select an available model.' };

    const now = new Date().toISOString();
    const source = input.sourceSessionId ? await this.store.load(input.sourceSessionId) : undefined;
    const copied = source && input.messages === undefined
      ? await this.models.context({
          sessionId: source.id,
          modelId: model.id,
          providerRevision: model.backend.revision,
          messages: source.messages,
        })
      : input.messages ?? [];
    const session: SessionConversation = {
      id: randomUUID(),
      runId: input.runId,
      parentId: input.parentId,
      agentId: input.agentId,
      modelId: model.id,
      instructions: input.instructions ?? '',
      policy: input.policy,
      ...(source && input.messages === undefined ? { receiptSources: [...new Set([source.id, ...(source.receiptSources ?? [])])] } : {}),
      context: input.context,
      access: structuredClone(input.access),
      messages: [
        {
          role: 'system' as const,
          content: sessionInstructions({
            ...input,
            context: input.contextInSystem === false ? undefined : input.context,
          }),
        },
        ...copied
          .filter((message) => message.role !== 'system')
          .map((message) => {
            const { continuation: _private, ...portable } = message as ModelMessage;

            return structuredClone(portable);
          }),
      ].map((message) => ({ ...message, id: randomUUID() })),
      messageCount: 0,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
    };
    const originals = copied.filter((message) => message.role !== 'system');
    if (source && input.messages === undefined)
      for (let index = 0; index < originals.length; index++)
        await this.models.remember({
          sessionId: session.id,
          messageId: session.messages[index + 1].id!,
          modelId: model.id,
          providerRevision: model.backend.revision,
          continuation: originals[index].continuation,
        });

    if (source && input.messages === undefined) {
      const key = JSON.stringify([model.id, model.backend.revision]);
      const priorId = `${source.id}:${key}`;
      const prior = await this.projections?.get(priorId) ?? this.projectionCache.get(priorId);
      if (prior) {
        const copiedProjection: ProjectionState = { id: `${session.id}:${key}`, revision: model.backend.revision, tokensPerByte: prior.tokensPerByte, entries: [] };
        this.projectionCache.set(copiedProjection.id, copiedProjection);
        await this.projections?.save(copiedProjection);
      }
    }

    await this.save(session);
    return { ok: true, sessionId: session.id };
  }

  /** Returns session metadata without loading its transcript. */
  async get(input: { id: string }): Promise<Session | undefined> {
    return this.store.get(input.id);
  }

  /** Returns a bounded page of portable conversation messages. */
  async history(input: SessionHistoryQuery): Promise<SessionHistory> {
    return this.store.history(input);
  }

  /** Joins an active turn without taking ownership of its execution. */
  async wait(input: {
    id: string;
    callerId?: string;
    signal?: AbortSignal;
  }): Promise<SessionWaitResult> {
    for (let id: string | undefined = input.id; id; id = this.active.get(id)?.waitingFor)
      if (id === input.callerId)
        return {
          ok: false,
          error:
            'These conversations would wait for each other. Read their status or continue other work instead.',
        };
    const caller = input.callerId ? this.active.get(input.callerId) : undefined;
    if (caller)
      caller.waitingFor = input.id;

    let onAbort!: () => void;
    try {
      const interrupted = new Promise<void>((resolve) => {
        onAbort = resolve;
      });
      input.signal?.addEventListener('abort', onAbort, {
        once: true,
      });
      if (input.signal?.aborted)
        onAbort();

      await Promise.race([this.active.get(input.id)?.settled, interrupted]);
      if (input.signal?.aborted)
        return { ok: false, interrupted: true, error: 'Waiting was interrupted.' };

      const session = await this.store.get(input.id);
      if (!session)
        return { ok: false, error: 'Session not found.' };

      return { ok: true, session };
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      if (caller)
        caller.waitingFor = undefined;
    }
  }

  /** Lists conversations, optionally restricted to one run. */
  async list(input: { runId?: string } = {}): Promise<Session[]> {
    return this.store.list(input);
  }

  /** Marks abandoned turns interrupted; their files and recorded messages remain authoritative observations. */
  async recover(): Promise<void> {
    for (const session of await this.store.list({
      status: 'running',
    }))
      if (session.status === 'running' && !this.active.has(session.id))
        await this.store.patch({
          id: session.id,
          changes: {
            status: 'interrupted',
            error: 'The previous process stopped. Saved history and files remain available.',
          },
        });
  }

  /** Removes an inactive conversation; an active conversation must be stopped first. */
  async delete(input: { id: string }): Promise<boolean> {
    if (this.active.has(input.id))
      return false;

    await this.store.delete(input.id);
    this.events.publish({
      type: 'session.deleted',
      data: input,
    });
    return true;
  }

  /** Selects the next model without changing identity or dropping shared history. */
  async switchModel(input: { sessionId: string; modelId: string }): Promise<boolean> {
    const session = await this.store.get(input.sessionId);
    const canSelect = session && this.models.get({
      id: input.modelId,
    });
    if (!canSelect)
      return false;

    const active = this.active.get(input.sessionId);
    if (active)
      active.modelId = input.modelId;

    const next = await this.store.patch({
      id: input.sessionId,
      changes: { modelId: input.modelId, updatedAt: new Date().toISOString() },
    });
    if (next)
      this.events.publish({
        type: 'session.updated',
        data: next,
      });

    return true;
  }

  /** Stops an active turn while preserving its already committed history and files. */
  interrupt(input: { sessionId: string }): void {
    this.active.get(input.sessionId)?.controller.abort();
  }

  /** Stops and joins conversations, optionally only those belonging to a particular run. */
  async close(input: { runId?: string } = {}): Promise<void> {
    const sessions = input.runId
      ? await this.list({
          runId: input.runId,
        })
      : undefined;
    const ids = sessions ? new Set(sessions.map((session) => session.id)) : undefined;
    const active = [...this.active].filter(([id]) => !ids || ids.has(id)).map(([, entry]) => entry);
    for (const entry of active)
      entry.controller.abort();
    await Promise.all(active.map((entry) => entry.settled));
    if (!input.runId)
      await this.evidence?.close();
  }

  /** Executes model requests and tool calls until the agent returns a result or the caller stops it. */
  async run(input: SessionTurn): Promise<SessionResult> {
    input = {
      ...input,
      tools: input.tools ? [...input.tools] : undefined,
      schema: structuredClone(input.schema),
    };
    if (this.active.has(input.sessionId))
      return { ok: false, sessionId: input.sessionId, error: 'This session is already running.' };

    const controller = new AbortController();
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    this.active.set(input.sessionId, {
      controller,
      modelId: input.modelId,
      settled,
      savedMessages: 0,
    });
    const abort = () => controller.abort();
    input.signal?.addEventListener('abort', abort, {
      once: true,
    });
    if (input.signal?.aborted)
      controller.abort();

    let session: SessionConversation | undefined;
    try {
      session = await this.store.load(input.sessionId);
      if (!session)
        return { ok: false, sessionId: input.sessionId, error: 'Session not found.' };

      const repaired = settledHistory(session.messages).map((message) =>
        message.id ? message : { ...message, id: randomUUID() });
      const changed =
        repaired.length !== session.messages.length ||
        repaired.some((message, index) => message.id !== session!.messages[index]?.id);

      if (changed)
        await this.store.replace({
          ...session,
          messages: repaired,
        });

      this.active.get(session.id)!.savedMessages = repaired.length;
      input = {
        ...input,
        readOnly: input.readOnly || session.access?.readOnly,
        tools: session.access?.tools
          ? session.access.tools.filter((name) => !input.tools || input.tools.includes(name))
          : input.tools,
      };
      session = {
        ...session,
        modelId: input.modelId ?? session.modelId,
        status: 'running',
        error: undefined,
        errorCode: undefined,
        messages: [...repaired, { role: 'user', content: input.input }],
      };
      await this.save(session);
      let requests = 0;

      while (true) {
        controller.signal.throwIfAborted();
        // A tool can explicitly select the next model; historical adapter state stays with its message.
        const selected = await this.store.get(session.id);
        if (selected)
          session = { ...session, modelId: selected.modelId };

        const model = this.models.get({
          id: session.modelId,
        });
        if (!model)
          return await this.finish(session, {
            ok: false,
            sessionId: session.id,
            error: 'The selected model is unavailable.',
          });

        const { maxRequests } = input;
        const allowanceReached = maxRequests !== undefined && requests >= maxRequests;
        if (allowanceReached)
          return await this.finish(session, {
            ok: false,
            sessionId: session.id,
            error: 'The request allowance supplied for this turn was reached.',
          });

        requests++;
        const requestId = randomUUID();
        const definitions = this.tools.definitions({
          names: input.tools,
          readOnly: input.readOnly,
        });
        const modelKey = JSON.stringify([model.id, model.backend.revision]);
        const projectionId = `${session.id}:${modelKey}`;
        const previousProjection = await this.projections?.get(projectionId) ?? this.projectionCache.get(projectionId);
        const tokensPerByte = previousProjection?.tokensPerByte ?? 0.25;
        const overheadBytes = Buffer.byteLength(JSON.stringify({
          tools: definitions,
          schema: input.schema,
        }), 'utf8');
        const privateMessages = await this.models.context({
          sessionId: session.id,
          modelId: model.id,
          providerRevision: model.backend.revision,
          messages: session.messages,
        });
        const projection = projectContext({
          id: projectionId,
          revision: model.backend.revision,
          previous: previousProjection,
          headroom: model.contextHeadroom,
          messages: privateMessages,
          contextTokens: model.contextTokens,
          outputTokens: model.outputTokens,
          overheadTokens: Math.ceil(overheadBytes * tokensPerByte),
          tokensPerByte,
        });
        const { messages } = projection;
        this.projectionCache.set(projectionId, projection.state);
        await this.projections?.save(projection.state);
        const requestBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8') + overheadBytes;
        const toolContext: ToolContext = {
          sessionId: session.id,
          runId: session.runId,
          workspace: input.workspace,
          projectId: input.projectId,
          readOnly: input.readOnly,
          tools: input.tools,
          signal: controller.signal,
        };
        let callbacks: Promise<void> = Promise.resolve();
        let response: ModelCompletion;
        let observedAttempts = false;
        const createdAt = new Date().toISOString();
        const pricing = structuredClone(model.pricing);
        const starts = new Map<number, string>();
        const recordAttempt = async (attempt: BackendAttempt): Promise<void> => {
          const startedAt = starts.get(attempt.attempt) ?? createdAt;
          starts.set(attempt.attempt, startedAt);
          const row: UsageAttempt = {
            ...attempt,
            id: `${requestId}:${attempt.attempt}`,
            requestId,
            sessionId: session!.id,
            runId: session!.runId,
            modelId: model.id,
            model: model.model,
            revision: model.backend.revision,
            scope: model.backend.usageScope ?? (model.backend.inputUsageScope === 'prompt' ? 'prompt' : 'unknown'),
            pricing,
            context: {
              bytes: requestBytes,
              historyMessages: session!.messages.length,
              messages: messages.length,
              density: tokensPerByte,
              compacted: projection.compacted,
              toolsHash: createHash('sha256').update(JSON.stringify(definitions)).digest('hex'),
              schemaHash: createHash('sha256').update(JSON.stringify(input.schema) ?? '').digest('hex'),
              prefixHash: createHash('sha256').update(JSON.stringify(messages).slice(0, 16384)).digest('hex'),
            },
            createdAt: startedAt,
            ...(attempt.status !== 'running' ? { finishedAt: new Date().toISOString() } : {}),
          };
          await this.usage?.record(row, {
            inputTokens: Math.max(model.contextTokens, requestBytes + 8192),
            outputTokens: model.outputTokens,
            bounded: model.backend.inputUsageScope === 'prompt',
          });
        };
        await recordAttempt({
          attempt: 0,
          status: 'running',
        });
        try {
          response = await model.backend.complete({
            sessionId: session.id,
            workspace: input.workspace,
            readOnly: input.readOnly,
            executeTool: (call) => {
              const operation = callbacks.then(async () => {
                session = {
                  ...session!,
                  messages: [
                    ...session!.messages,
                    {
                      id: randomUUID(),
                      role: 'assistant',
                      content: '',
                      toolCalls: [call],
                      modelId: model.id,
                    },
                  ],
                };
                await this.save(session);
                const executed = await this.performTool({
                  session,
                  call,
                  context: toolContext,
                });
                session = executed.session;
                return { ...executed.result, content: executed.session.messages.at(-1)!.content };
              });
              callbacks = operation.then(() => {});
              void callbacks.catch(() => {});
              return operation;
            },
            requestId,
            model: model.model,
            messages,
            tools: definitions,
            schema: input.schema,
            maxOutputTokens: model.outputTokens,
            contextTokens: model.contextTokens,
            signal: controller.signal,
            onProgress() {},
            onAttempt: async (attempt) => {
              observedAttempts = true;
              if (attempt.status === 'running')
                starts.set(attempt.attempt, new Date().toISOString());

              await recordAttempt(attempt);
            },
            onRetry: (retry) =>
              this.events.publish({
                type: 'session.retry',
                data: { sessionId: session!.id, runId: session!.runId, requestId, ...retry },
              }),
            onEvent: (event) => {
              if (event.type === 'text.delta')
                this.events.publish({
                  type: 'session.text',
                  data: {
                    sessionId: session!.id,
                    runId: session!.runId,
                    requestId,
                    text: event.text,
                  },
                });
            },
          });
          if (!observedAttempts)
            await recordAttempt({
              attempt: 0,
              status: 'completed',
              usage: response.usage,
              timing: response.timing,
            });
        } catch (error) {
          if (!observedAttempts)
            await recordAttempt({
              attempt: 0,
              status: 'failed',
              errorCode: isProviderFailure(error) ? error.code : undefined,
              outcome: isProviderFailure(error) ? error.outcome : 'unknown',
            });

          throw error;
        } finally {
          await callbacks;
        }

        const inputTokens = response.usage?.inputTokens;
        const hasInputUsage = inputTokens !== undefined && inputTokens > 0;
        const hasPromptUsage = model.backend.inputUsageScope === 'prompt';
        const canCalibrate = hasInputUsage && hasPromptUsage;

        if (canCalibrate) {
          projection.state.tokensPerByte = Math.max(tokensPerByte, inputTokens / requestBytes);
          this.projectionCache.set(projectionId, projection.state);
          await this.projections?.save(projection.state);
        }

        // Correlation IDs are a transport boundary, not an agent policy. Invalid batches
        // cannot be executed or appended as an ambiguous tool exchange.
        const calls = response.message.toolCalls ?? [];
        const hasIncompleteCalls = calls.some(({ id, name }) => !id || !name);
        const hasDuplicateCalls = new Set(calls.map(({ id }) => id)).size !== calls.length;
        if (hasIncompleteCalls || hasDuplicateCalls)
          return await this.finish(session, {
            ok: false,
            sessionId: session.id,
            error:
              'The model returned tool calls without unique, nonempty IDs and names. No action was executed.',
          });

        await this.activity.append({
          sessionId: session.id,
          runId: session.runId,
          type: 'model.completed',
          data: {
            requestId,
            modelId: model.id,
            model: response.model,
            finish: response.finish,
            usage: response.usage,
          },
        });
        const messageId = randomUUID();
        await this.models.remember({
          sessionId: session.id,
          messageId,
          modelId: model.id,
          providerRevision: model.backend.revision,
          continuation: response.message.continuation,
        });
        session = this.withResponse({
          session,
          response,
          messageId,
          modelId: model.id,
        });
        await this.save(session);
        const switched = this.active.get(session.id)?.modelId;
        const modelChanged = switched && switched !== model.id;
        if (modelChanged) {
          session = {
            ...session,
            modelId: switched,
            messages: [
              ...session.messages,
              ...calls.map((call) => ({
                id: randomUUID(),
                role: 'tool' as const,
                toolCallId: call.id,
                toolName: call.name,
                content:
                  'The model changed before this proposal was dispatched. No action was performed.',
              })),
              {
                id: randomUUID(),
                role: 'user',
                content:
                  'Continue this task with the selected model using the saved files and observed work. Inspect current state rather than repeating completed actions.',
              },
            ],
          };
          await this.save(session);
          continue;
        }

        const outputTruncated = response.finish === 'length';
        const proposalIncomplete = calls.length > 0 && response.finish === 'stop';
        if (outputTruncated || proposalIncomplete) {
          session = {
            ...session,
            messages: [
              ...session.messages,
              ...(response.message.toolCalls ?? []).map((call) => ({
                role: 'tool' as const,
                toolCallId: call.id,
                toolName: call.name,
                content:
                  'This proposal did not have a complete tool-call terminal. The tool was not executed.',
              })),
              {
                role: 'user',
                content:
                  'The previous response was incomplete or did not end as a tool request. Its proposed tools were not executed. Continue from the saved task and observed tool results. Return the next useful tool call or a concise final answer; do not repeat completed actions.',
              },
            ],
          };
          await this.save(session);
          continue;
        }

        if (response.finish === 'failed')
          return await this.finish(session, {
            ok: false,
            sessionId: session.id,
            error: 'The model could not complete its response.',
          });

        if (!calls.length)
          return await this.finish(session, {
            ok: true,
            sessionId: session.id,
            text: response.message.content,
          });

        for (const call of calls) {
          session = (await this.performTool({
            session,
            call,
            context: toolContext,
          })).session;
        }
      }
    } catch (error) {
      if (!session)
        throw error;

      if (controller.signal.aborted)
        return await this.finish(session, {
          ok: false,
          sessionId: session.id,
          interrupted: true,
          error: 'Work was interrupted. Saved files and history are available for a new run.',
        });

      return await this.finish(session, {
        ok: false,
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
        errorCode: isProviderFailure(error) ? error.code : undefined,
      });
    } finally {
      input.signal?.removeEventListener('abort', abort);
      this.active.delete(input.sessionId);
      resolveSettled();
    }
  }

  private async performTool(input: {
    session: SessionConversation;
    call: ModelToolCall;
    context: ToolContext;
  }): Promise<{ session: SessionConversation; result: ToolResult }> {
    const { session, call, context } = input;
    context.signal.throwIfAborted();
    const action = await this.activity.append({
      sessionId: session.id,
      runId: session.runId,
      type: 'tool.started',
      data: { call },
    });
    const effect = this.tools.effect({
      name: call.name,
    });
    const before = effect === 'read' ? await this.evidence?.snapshot(context.workspace, false, context.signal) : undefined;
    const end = effect !== 'read' ? this.evidence?.begin(context.workspace) : undefined;
    let result: ToolResult;
    try {
      result = await this.tools.execute({
        name: call.name,
        arguments: call.arguments,
        context,
        names: context.tools,
      });
    } finally { end?.(); }
    const canceledEvidence = (error: unknown): undefined => {
      if (!context.signal.aborted)
        throw error;

      return undefined;
    };
    let tree = await this.evidence?.snapshot(context.workspace, false, context.signal).catch(canceledEvidence);
    if (effect === 'read' && tree !== before)
      tree = undefined;

    const observation: NonNullable<SessionMessage['observation']> = {
      effect,
      command: result.command,
      inputHash: observationHash([call.name, call.arguments]),
      resultHash: observationHash(result),
      tree,
      isError: !!result.isError,
      exitCode: result.exitCode,
    };
    let repeats = repeatedObservation(session.messages, observation);
    if (repeats >= 3) {
      const fresh = await this.evidence?.snapshot(context.workspace, true, context.signal).catch(canceledEvidence);
      if (fresh !== tree) {
        observation.tree = fresh;
        repeats = repeatedObservation(session.messages, observation);
      }
    }

    observation.repeats = repeats;
    if (repeats >= 3)
      this.events.publish({
        type: 'session.repetition',
        data: { sessionId: session.id, runId: session.runId, tool: call.name, repeats },
      });

    await this.activity.append({
      sessionId: session.id,
      runId: session.runId,
      type: 'tool.completed',
      data: { actionId: action.id, call, result },
    });
    // The saved receipt keeps the complete output addressable without crowding the conversation.
    const receipts = this.receipts;
    const { content, receipt } = receipts
      ? compactToolResult({
          id: action.id,
          sessionId: session.id,
          runId: session.runId,
          toolName: call.name,
          result,
        })
      : { content: result.content };
    if (receipt && receipts)
      await receipts.save(receipt);

    const next: SessionConversation = {
      ...session,
      messages: [
        ...session.messages,
        {
          id: randomUUID(),
          role: 'tool',
          content,
          toolCallId: call.id,
          toolName: call.name,
          observation,
        },
      ],
    };
    await this.save(next);
    return { session: next, result };
  }

  private withResponse(input: {
    session: SessionConversation;
    response: ModelCompletion;
    messageId: string;
    modelId: string;
  }): SessionConversation {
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
  }

  private async save(session: SessionConversation): Promise<void> {
    session.messages = session.messages.map((message) => message.id ? message : { ...message, id: randomUUID() });
    const active = this.active.get(session.id);
    const next = {
      ...session,
      modelId: this.active.get(session.id)?.modelId ?? session.modelId,
      messages: session.messages.map((message) =>
        message.id ? message : { ...message, id: randomUUID() }),
      updatedAt: new Date().toISOString(),
    };
    const { messages, ...metadata } = next;
    const added = messages.slice(active?.savedMessages ?? 0);
    const latest = latestAssistant(messages);
    const header: Session = {
      ...metadata,
      messageCount: messages.length,
      preview:
        latest?.content.slice(0, 500) || latest?.toolCalls?.map(({ name }) => name).join(', '),
    };
    await this.store.append({
      session: header,
      messages: added,
    });

    if (active)
      active.savedMessages = messages.length;

    this.events.publish({
      type: 'session.updated',
      data: header,
    });

    if (added.length)
      this.events.publish({
        type: 'session.messages',
        data: { id: session.id, runId: session.runId, messageCount: messages.length },
      });
  }

  private async finish(
    session: SessionConversation,
    result: SessionResult,
  ): Promise<SessionResult> {
    await this.save({
      ...session,
      status: result.ok ? 'completed' : result.interrupted ? 'interrupted' : 'failed',
      result: result.text,
      error: result.error,
      errorCode: result.errorCode,
    });
    return result;
  }
}
