import type { Notifications } from '#modules/events';
import type { ToolContext, ToolResult, Tools } from '#modules/tools';
import type { SessionMessage, Usage } from '#shared/contracts';
import { randomUUID } from 'node:crypto';
import type { ModelToolCall } from '../../agent/contracts/model.ts';
import type { ActivityHistory } from './activity.ts';
import { WorkspaceEvidence, observationHash, repeatedObservation } from './observations.ts';
import { compactToolResult, type ReceiptStore } from './receipts.ts';
import type { SessionConversation } from './session.ts';

/** An executed tool and its portable conversation addition; the session owner persists the addition. */
export interface ToolExecutionResult {
  session: SessionConversation;
  result: ToolResult;
}

/** Owns tool observations and receipts, independently of the conversation's lifetime. */
export class SessionToolExecution {
  private tools: Tools;
  private activity: ActivityHistory;
  private events: Notifications;
  private receipts?: ReceiptStore;
  private evidence?: WorkspaceEvidence;
  private usage?: Pick<Usage, 'summary'>;

  constructor(input: { usage?: Pick<Usage, 'summary'>; tools: Tools; activity: ActivityHistory; events: Notifications; receipts?: ReceiptStore; workspaceState?: (workspace: string, signal: AbortSignal) => Promise<string | undefined> }) {
    this.tools = input.tools;
    this.usage = input.usage;
    this.activity = input.activity;
    this.events = input.events;
    this.receipts = input.receipts;
    if (input.workspaceState)
      this.evidence = new WorkspaceEvidence(input.workspaceState);
  }

  /** Cancels and joins outstanding evidence captures after session work settles. */
  async close(): Promise<void> {
    await this.evidence?.close();
  }

  /** Dispatches once and preserves observed results even if post-execution evidence is canceled. */
  async execute(input: {
    session: SessionConversation;
    call: ModelToolCall;
    context: ToolContext;
  }): Promise<ToolExecutionResult> {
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

    // Planning feedback must not discard an already observed tool result if its read fails.
    const budget = context.runId
      ? (await this.usage?.summary({
          runId: context.runId,
        }).catch(() => undefined))?.budget
      : undefined;
    const observation: NonNullable<SessionMessage['observation']> = {
      effect,
      command: result.command,
      ...(budget ? { budget: structuredClone(budget) } : {}),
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
    const compacted = receipts
      ? compactToolResult({
          id: action.id,
          sessionId: session.id,
          runId: session.runId,
          toolName: call.name,
          result,
        })
      : { content: result.content, receipt: undefined };
    let content = compacted.content;
    const receipt = compacted.receipt;
    if (receipt && receipts)
      try {
        await receipts.save(receipt);
      } catch {
        // Preserve the actual result in history when the optional full-output store fails.
        content = result.content;
      }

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
    return { session: next, result };
  }
}
