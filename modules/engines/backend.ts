import type { ToolResult } from '#modules/tools';
import type {
  AvailableModel,
  ModelCompletion,
  ModelProvider,
  ModelTiming,
  ModelToolCall,
  ModelUsage,
} from '../../agent/contracts/model.ts';

type ModelRequest = Parameters<ModelProvider['complete']>[0];

/** A transport attempt is separate from a logical request and from native internal generations. */
export interface BackendAttempt {
  attempt: number;
  status: 'running' | 'completed' | 'failed';
  usage?: ModelUsage;
  timing?: ModelTiming;
  errorCode?: string;
  outcome?: 'not-dispatched' | 'rejected' | 'unknown';
}

/** A request can target a model API or a native agent process in the same conversation. */
export interface BackendRequest extends ModelRequest {
  sessionId: string;
  workspace: string;
  readOnly?: boolean;
  /** Observes a safe transport retry; it never authorizes repeating a tool effect. */
  onRetry?: (retry: { attempt: number; errorCode: string; delayMs: number }) => void;
  onAttempt?: (attempt: BackendAttempt) => Promise<void>;
  /** Dispatches a native backend's tools through the host's history and access boundary. */
  executeTool(call: ModelToolCall): Promise<ToolResult>;
}

/** Native execution context stays out of portable HTTP model transport contracts. */
export interface SessionBackend {
  /** Commits validated admission settings when a model is registered, without starting inference. */
  activate?(): void;
  readonly id: string;
  readonly revision: string;
  /** Opt in only when input usage describes this prompt, not a native turn/thread total. */
  readonly inputUsageScope?: 'prompt';
  readonly usageScope?: 'prompt' | 'native-turn';
  /** Adapter supports resuming private reasoning at a truncated assistant boundary. */
  readonly reasoningContinuation?: 'assistant';
  /** Retires idle resources without interrupting an already dispatched turn. */
  retire?(): void;
  close?(): Promise<void>;
  /** Reads model metadata without starting a generation. */
  listModels?(input: { signal: AbortSignal }): Promise<AvailableModel[]>;
  /** Completes a host request, optionally calling registered tools through the callback. */
  complete(input: BackendRequest): Promise<ModelCompletion>;
}
