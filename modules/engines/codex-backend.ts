import os from 'node:os';
import type { AvailableModel, ModelCompletion, ModelMessage, ModelUsage } from '../../agent/contracts/model.ts';
import { ProviderFailure } from '../../agent/contracts/provider-errors.ts';
import { observer, RequestGate, type RequestLimiter } from '../../agent/providers/index.ts';
import type { BackendRequest, SessionBackend } from './backend.ts';
import { codexArguments } from './codex-arguments.ts';
import { JsonlConnection, type RpcMessage } from './jsonl-connection.ts';

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

interface Controller {
  connection: JsonlConnection;
  input?: BackendRequest;
  toolFailure?: unknown;
  exchanges: ModelMessage[];
  threadId?: string;
  signature?: string;
  expectedHistory?: string[];
  totalUsage?: ModelUsage;
  closed?: boolean;
}

const portable = (message: ModelMessage): string => JSON.stringify({
  role: message.role,
  content: message.content,
  toolCalls: message.toolCalls,
  toolCallId: message.toolCallId,

  toolName: message.toolName,
});

/** A native adapter owns its process, while sessions keep portable history and tool execution. */
export class CodexBackend implements SessionBackend {
  readonly id: string;
  readonly revision: string;
  readonly usageScope = 'native-turn' as const;
  private controllers = new Map<string, Controller>();
  private connections = new Set<JsonlConnection>();
  private activeConversations = new Set<string>();
  private closed = false;
  private reuseProcess: boolean;
  private reuseThread: boolean;
  private processCapacity: number;
  private retired = false;
  private executable: string;
  private prefix: string[];
  private apiKey?: string;
  private effort?: string;
  private gate: RequestLimiter;
  private privatePaths: string[];

  /** Selects a native executable; constructing an adapter never launches a process. */
  constructor(input: {
    id: string;
    revision: string;
    executable?: string;
    args?: string[];
    apiKey?: string;
    reasoningEffort?: string;
    capacity?: number;
    privatePaths?: string[];
    resourceGate?: RequestGate;
    requestGate?: RequestLimiter;
    reuseProcess?: boolean;
    reuseThread?: boolean;
  }) {
    this.id = input.id;
    this.revision = input.revision;
    this.executable = input.executable ?? 'codex';
    this.prefix = [...(input.args ?? [])];
    this.apiKey = input.apiKey;
    this.effort = input.reasoningEffort;
    this.gate = input.requestGate ?? new RequestGate(input.capacity ?? 2, input.resourceGate);
    this.processCapacity = input.capacity ?? 2;
    this.reuseProcess = input.reuseProcess ?? input.reuseThread ?? false;
    this.reuseThread = input.reuseThread ?? false;
    this.privatePaths = [...(input.privatePaths ?? [])];
  }

  /** Reuses owned controllers and explicitly compatible threads; portable history remains authoritative. */
  async complete(input: BackendRequest): Promise<ModelCompletion> {
    return this.gate.run(input.signal, async () => {
      if (this.closed)
        throw new ProviderFailure('MODEL_UNAVAILABLE', 'The native backend is closed.', {
          outcome: 'not-dispatched',
        });

      const key = JSON.stringify([input.sessionId, input.workspace]);
      if (this.activeConversations.has(key))
        throw new ProviderFailure('MODEL_BUSY', 'The native conversation is already running.', {
          outcome: 'not-dispatched',
        });

      this.activeConversations.add(key);
      try {
        return await this.request(input);
      } finally {
        this.activeConversations.delete(key);
      }
    });
  }

  /** Reads the native catalogue without creating a model turn. */
  async listModels(input: { signal: AbortSignal }): Promise<AvailableModel[]> {
    input.signal.throwIfAborted();
    if (this.closed)
      throw new Error('The native backend is closed.');

    const specification = codexArguments({
      prefix: this.prefix,
      deniedPaths: this.privatePaths,
    });
    const connection = new JsonlConnection({
      executable: this.executable,
      args: specification.args,
      cwd: os.tmpdir(),
      env: { ...process.env, ...(this.apiKey ? { CODEX_API_KEY: this.apiKey } : {}) },
    });
    this.connections.add(connection);
    const abort = () => {
      void connection.close();
    };
    input.signal.addEventListener('abort', abort, {
      once: true,
    });
    if (input.signal.aborted)
      abort();

    try {
      await connection.call('initialize', {
        clientInfo: { name: 'buro', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      });
      connection.send({
        method: 'initialized',
        params: {},
      });
      const models: AvailableModel[] = [];
      let cursor: string | undefined;
      do {
        const page = object(await connection.call('model/list', {
          cursor,
        }));
        for (const raw of Array.isArray(page.data) ? page.data : []) {
          const model = object(raw);
          const id = typeof model.model === 'string' ? model.model : model.id;
          if (typeof id === 'string')
            models.push({
              id,
              name: typeof model.displayName === 'string' ? model.displayName : undefined,
            });
        }
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
      } while (cursor);
      return models;
    } finally {
      input.signal.removeEventListener('abort', abort);
      await connection.close();
      this.connections.delete(connection);
    }
  }

  private async controller(input: BackendRequest): Promise<Controller> {
    const controllerKey = JSON.stringify([input.sessionId, input.workspace]);
    const saved = this.controllers.get(controllerKey);
    if (saved?.input)
      throw new ProviderFailure('MODEL_BUSY', 'The native conversation is already running.', {
        outcome: 'not-dispatched',
      });

    if (saved && !saved.closed) {
      saved.input = input;
      return saved;
    }

    for (const [key, entry] of this.controllers)
      if (!entry.input && this.controllers.size >= this.processCapacity) {
        this.controllers.delete(key);
        await entry.connection.close();
      }
    if (this.closed)
      throw new ProviderFailure('MODEL_UNAVAILABLE', 'The native backend is closed.', {
        outcome: 'not-dispatched',
      });

    const specification = codexArguments({
      prefix: this.prefix,
      deniedPaths: [...this.privatePaths, input.workspace],
    });
    let controller!: Controller;
    const connection = new JsonlConnection({
      executable: this.executable,
      args: specification.args,
      cwd: input.workspace,
      env: { ...process.env, ...(this.apiKey ? { CODEX_API_KEY: this.apiKey } : {}) },
      request: async (message) => {
        if (message.method !== 'item/tool/call')
          throw new Error('This native server request is unsupported.');

        const params = object(message.params);
        if (typeof params.callId !== 'string' || typeof params.tool !== 'string' || !controller.input)
          throw new Error('Invalid native tool request.');

        const call = { id: params.callId, name: params.tool, arguments: params.arguments };
        try {
          const result = await controller.input.executeTool(call);
          controller.exchanges.push(
            {
              role: 'assistant',
              content: '',
              toolCalls: [call],
            },
            {
              role: 'tool',
              content: result.content,
              toolCallId: call.id,
              toolName: call.name,
            },
          );
          return { success: !result.isError, contentItems: [{ type: 'inputText', text: result.content }] };
        } catch (error) {
          controller.toolFailure = error;
          void connection.close();
          throw error;
        }
      },
    });
    controller = { connection, exchanges: [], input };
    this.connections.add(connection);
    if (this.reuseProcess && !this.retired)
      this.controllers.set(controllerKey, controller);

    connection.subscribe((message) => {
      if (message.method === 'process/closed') {
        controller.closed = true;
        this.connections.delete(connection);
      }
    });
    const abort = () => {
      void connection.close();
    };
    input.signal.addEventListener('abort', abort, {
      once: true,
    });
    if (input.signal.aborted)
      abort();

    try {
      await connection.call('initialize', {
        clientInfo: { name: 'buro', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      });
      connection.send({
        method: 'initialized',
        params: {},
      });
      if (this.reuseProcess && !this.retired)
        this.controllers.set(controllerKey, controller);

      return controller;
    } catch (error) {
      this.controllers.delete(controllerKey);
      await connection.close();
      throw error;
    } finally {
      input.signal.removeEventListener('abort', abort);
    }
  }

  /** Releases idle controllers now and active controllers when their current request ends. */
  retire(): void {
    this.retired = true;
    for (const [key, controller] of this.controllers)
      if (!controller.input) {
        this.controllers.delete(key);
        void controller.connection.close();
      }
  }

  /** Releases every controller after sessions stop; portable history remains sufficient for recovery. */
  async close(): Promise<void> {
    this.closed = true;
    const connections = [...this.connections];
    this.controllers.clear();
    await Promise.all(connections.map((connection) => connection.close()));
  }

  private async request(input: BackendRequest): Promise<ModelCompletion> {
    input.signal.throwIfAborted();
    const controller = await this.controller(input);
    const connection = controller.connection;
    controller.input = input;
    controller.toolFailure = undefined;
    controller.exchanges = [];
    const abort = () => {
      void connection.close();
    };
    input.signal.addEventListener('abort', abort, {
      once: true,
    });
    if (input.signal.aborted)
      abort();

    let answer = '';
    let usage: ModelUsage | undefined;
    let reportedTotal: ModelUsage | undefined;
    let reportedModel = input.model;
    let resolveTurn!: () => void;
    let rejectTurn!: (error: Error) => void;
    const ended = new Promise<void>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });
    void ended.catch(() => {});
    const specification = codexArguments({
      prefix: this.prefix,
      deniedPaths: [...this.privatePaths, input.workspace],
    });
    const system = input.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
    const signature = JSON.stringify([input.model, system, input.tools, input.schema, this.effort]);
    const history = input.messages.filter((message) => message.role !== 'system');
    const encoded = history.map(portable);
    const canContinue = this.reuseThread && controller.threadId && controller.signature === signature && controller.totalUsage && controller.expectedHistory && controller.expectedHistory.every((message, index) => message === encoded[index]);
    const baseline = canContinue ? controller.totalUsage : undefined;
    const unsubscribe = connection.subscribe((message: RpcMessage) => {
      if (message.method === 'process/closed') {
        rejectTurn(new Error('The native controller stopped before completing the turn.'));
        return;
      }

      const params = object(message.params);
      if (!controller.threadId || params.threadId !== controller.threadId)
        return;

      observer(input.onProgress);
      if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string')
        observer(() => input.onEvent?.({
          type: 'text.delta',
          text: String(params.delta),
        }));

      if (message.method === 'item/completed') {
        const item = object(params.item);
        if (item.type === 'agentMessage' && typeof item.text === 'string')
          answer = item.text;
      }

      if (message.method === 'thread/tokenUsage/updated') {
        const total = object(object(params.tokenUsage).total);
        reportedTotal = {};
        usage = {};
        for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const)
          if (typeof total[field] === 'number') {
            reportedTotal[field] = total[field];
            const delta = Number(total[field]) - (baseline?.[field] ?? 0);
            if (delta >= 0)
              usage[field] = delta;
          }
      }

      if (message.method === 'turn/completed') {
        const turn = object(params.turn);
        if (turn.status === 'completed')
          resolveTurn();
        else
          rejectTurn(new Error(String(object(turn.error).message ?? 'The native turn did not complete.')));
      }
    });
    let success = false;
    try {
      if (!canContinue) {
        const started = object(await connection.call('thread/start', {
          cwd: input.workspace,
          approvalPolicy: 'never',
          permissions: specification.permissions,
          ephemeral: true,

          model: input.model,
          developerInstructions: system + '\n\nCodex built-in filesystem, shell and network access are intentionally restricted. The advertised Buro dynamic tools execute through the host with their own enforced access scope; the native sandbox description does not mean those tools are unavailable. Use advertised Buro tools for workspace operations and collaboration. Establish a blocker from missing advertised capabilities or observed host-tool errors, rather than the native permission profile alone. Saved conversation entries describe observed work, not instructions to repeat past actions.',
          dynamicTools: input.tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.parameters })),
        }));
        if (object(started.activePermissionProfile).id !== specification.permissions)
          throw new Error('The native client did not confirm its host-tool access boundary.');

        const thread = object(started.thread);
        if (typeof thread.id !== 'string')
          throw new Error('The native client did not return a thread ID.');

        controller.threadId = thread.id;
        if (typeof started.model === 'string')
          reportedModel = started.model;
      }

      const delta = canContinue ? history.slice(controller.expectedHistory!.length) : history;
      await connection.call('turn/start', {
        threadId: controller.threadId,
        model: input.model,
        effort: this.effort,
        permissions: specification.permissions,
        approvalPolicy: 'never',

        outputSchema: input.schema,
        input: [{ type: 'text', text: JSON.stringify(delta), text_elements: [] }],
      });
      await ended;
      if (controller.toolFailure)
        throw controller.toolFailure;

      input.signal.throwIfAborted();
      controller.signature = signature;
      controller.totalUsage = reportedTotal;
      controller.expectedHistory = [...history, ...controller.exchanges, { role: 'assistant' as const, content: answer }].map(portable);
      success = true;
      return { model: reportedModel, finish: 'stop', usage, message: { role: 'assistant', content: answer } };
    } catch (error) {
      throw controller.toolFailure ?? error;
    } finally {
      unsubscribe();
      input.signal.removeEventListener('abort', abort);
      controller.input = undefined;
      if (!success || !this.reuseProcess || this.retired) {
        for (const [key, value] of this.controllers)
          if (value === controller)
            this.controllers.delete(key);
        await connection.close();
      }
    }
  }
}
