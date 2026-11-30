import type { BackendAttempt } from '#modules/engines';
import type { Notifications } from '#modules/events';
import type { Model } from '#modules/models';
import type { ToolContext, ToolResult } from '#modules/tools';
import type { Usage, UsageAttempt } from '#shared/contracts';
import { createHash, randomUUID } from 'node:crypto';
import type { ModelCompletion, ModelToolCall, ToolDefinition } from '../../agent/contracts/model.ts';
import { isProviderFailure } from '../../agent/contracts/provider-errors.ts';
import type { SessionConversation } from './session.ts';
import { type SessionViews } from './views.ts';

/** Backend completion and the stable identity used by its attempt records and activity. */
export interface SessionModelResult {
  response: ModelCompletion;
  requestId: string;
}

/** Owns one request's backend callbacks, attempt metering and portable request view. */
export class SessionModelTurn {
  private events: Notifications;
  private usage?: Usage;
  private views: SessionViews;

  constructor(input: { events: Notifications; usage?: Usage; views: SessionViews }) {
    this.events = input.events;
    this.usage = input.usage;
    this.views = input.views;
  }

  /** Executes a logical request and joins native callbacks before returning or failing. */
  async complete(input: { session: SessionConversation; model: Model; definitions: ToolDefinition[]; schema?: unknown; context: ToolContext; executeTool(call: ModelToolCall): Promise<ToolResult> }): Promise<SessionModelResult> {
    const { session, model, definitions, schema, context } = input;
    const requestId = randomUUID();
    const view = await this.views.prepare({
      session,
      model,
      definitions,
      schema,
      workspace: context.workspace,
      readOnly: context.readOnly,
    });
    let callbacks: Promise<void> = Promise.resolve();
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
        sessionId: session.id,
        runId: session.runId,
        modelId: model.id,
        model: model.model,
        revision: model.backend.revision,
        scope: model.backend.usageScope ?? (model.backend.inputUsageScope === 'prompt' ? 'prompt' : 'unknown'),
        pricing,
        context: {
          bytes: view.bytes,
          historyMessages: session.messages.length,
          messages: view.messages.length,
          density: view.density,
          compacted: view.compacted,
          toolsHash: createHash('sha256').update(JSON.stringify(definitions)).digest('hex'),
          schemaHash: createHash('sha256').update(JSON.stringify(schema) ?? '').digest('hex'),
          prefixHash: createHash('sha256').update(JSON.stringify(view.messages).slice(0, 16384)).digest('hex'),
        },
        createdAt: startedAt,
        ...(attempt.status !== 'running' ? { finishedAt: new Date().toISOString() } : {}),
      };
      await this.usage?.record(row, {
        inputTokens: Math.max(model.contextTokens, view.bytes + 8192),
        outputTokens: model.outputTokens,
        bounded: model.backend.inputUsageScope === 'prompt',
      });
    };
    await recordAttempt({
      attempt: 0,
      status: 'running',
    });
    let response: ModelCompletion;
    try {
      response = await model.backend.complete({
        sessionId: session.id,
        workspace: context.workspace,
        readOnly: context.readOnly,
        executeTool: (call) => {
          const operation = callbacks.then(() => input.executeTool(call));
          callbacks = operation.then(() => {});
          void callbacks.catch(() => {});
          return operation;
        },
        requestId,
        model: model.model,
        messages: view.messages,
        tools: definitions,
        schema,
        maxOutputTokens: model.outputTokens,
        contextTokens: model.contextTokens,
        signal: context.signal,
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
            data: { sessionId: session.id, runId: session.runId, requestId, ...retry },
          }),
        onEvent: (event) => {
          if (event.type === 'text.delta')
            this.events.publish({
              type: 'session.text',
              data: {
                sessionId: session.id,
                runId: session.runId,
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

    await this.views.calibrate({
      view,
      model,
      usage: response.usage,
    });
    return { response, requestId };
  }
}
