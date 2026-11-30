import type { Model, Models } from '#modules/models';
import type { RecordStore } from '#modules/storage';
import type { ModelMessage, ModelUsage, ToolDefinition } from '../../agent/contracts/model.ts';
import { projectContext, type ProjectionState } from './context.ts';
import type { SessionConversation } from './session.ts';

/** One prepared request view, with its immutable size and projection identity. */
export interface SessionRequestView {
  messages: ModelMessage[];
  state: ProjectionState;
  bytes: number;
  density: number;
  compacted: boolean;
}

/** Owns portable projection checkpoints and calibration; private continuation stays model-owned. */
export class SessionViews {
  private store?: RecordStore<ProjectionState>;
  private cache = new Map<string, ProjectionState>();
  private models: Models;

  constructor(input: { models: Models; store?: RecordStore<ProjectionState> }) {
    this.models = input.models;
    this.store = input.store;
  }

  /** Copies measured density without treating the source's projected entries as the new history. */
  async copy(input: { sourceSessionId: string; sessionId: string; model: Model }): Promise<void> {
    const { model, sessionId, sourceSessionId } = input;
    const key = JSON.stringify([model.id, model.backend.revision]);
    const priorId = `${sourceSessionId}:${key}`;
    const prior = await this.store?.get(priorId) ?? this.cache.get(priorId);
    if (!prior)
      return;

    const state: ProjectionState = { id: `${sessionId}:${key}`, revision: model.backend.revision, tokensPerByte: prior.tokensPerByte, entries: [] };
    this.cache.set(state.id, state);
    await this.store?.save(state);
  }

  /** Selects and persists a bounded view without changing saved portable history. */
  async prepare(input: { session: SessionConversation; model: Model; definitions: ToolDefinition[]; schema?: unknown; workspace: string; readOnly?: boolean }): Promise<SessionRequestView> {
    const { session, model, definitions, schema } = input;
    const modelKey = JSON.stringify([model.id, model.backend.revision]);
    const projectionId = `${session.id}:${modelKey}`;
    const previousProjection = await this.store?.get(projectionId) ?? this.cache.get(projectionId);
    const tokensPerByte = previousProjection?.tokensPerByte ?? 0.25;
    const overheadBytes = Buffer.byteLength(JSON.stringify({
      tools: definitions,
      schema: schema,
    }), 'utf8');
    const projected = session.resume
      ? [session.messages[0], { id: 'resume:' + session.id, role: 'user' as const, content: session.resume.summary }, ...session.messages.slice(session.resume.historyEnd)]
      : session.messages;
    const history = await this.models.context({
      sessionId: session.id,
      modelId: model.id,
      providerRevision: model.backend.revision,
      messages: projected,
    });
    const execution = '\n\nTool execution workspace (data): ' + JSON.stringify({
      workspace: input.workspace,
      readOnly: input.readOnly === true,
      ...(session.resume ? { savedHistoryBefore: session.resume.historyEnd } : {}),
    }) + '\nUse paths relative to this root. Shell commands already start in this workspace. Absolute workspace and temporary paths in saved tool output are historical and may belong to an earlier execution environment. Resolve scratch paths from the current shell’s $TMPDIR rather than reusing or recreating an old absolute temporary path.';
    const privateMessages = history.map((message, index) => index === 0 && message.role === 'system' ? { ...message, content: message.content + execution } : message);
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
    this.cache.set(projectionId, projection.state);
    await this.store?.save(projection.state);
    const requestBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8') + overheadBytes;
    return { messages, state: projection.state, bytes: requestBytes, density: tokensPerByte, compacted: projection.compacted };
  }

  /** Only prompt-scoped reported usage may increase the density used by later views. */
  async calibrate(input: { view: SessionRequestView; model: Model; usage?: ModelUsage }): Promise<void> {
    const { view, model, usage } = input;
    if (!usage?.inputTokens || model.backend.inputUsageScope !== 'prompt')
      return;

    const state = { ...view.state, tokensPerByte: Math.max(view.density, usage.inputTokens / view.bytes) };
    this.cache.set(state.id, state);
    await this.store?.save(state);
  }
}
