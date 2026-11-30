import type { Session, SessionAccess, SessionHistory, SessionHistoryQuery, SessionMessage } from '#shared/contracts';
import type { ModelMessage } from '../../agent/contracts/model.ts';

/** A selected conversation loaded for execution, rather than a list projection. */
export interface SessionConversation extends Session {
  messages: SessionMessage[];
}

/** Stores metadata and messages independently, with atomic append and migration. */
export interface SessionStore {
  /** Reads metadata without fetching messages. */
  get(id: string): Promise<Session | undefined>;
  /** Selects metadata in storage by owner or current status. */
  list(input?: { runId?: string; status?: string }): Promise<Session[]>;
  /** Reads one bounded window. */
  history(input: SessionHistoryQuery): Promise<SessionHistory>;
  /** Loads one selected conversation for execution or copying. */
  load(id: string): Promise<SessionConversation | undefined>;
  /** Atomically commits metadata and only the supplied new messages. */
  append(input: { session: Session; messages: SessionMessage[] }): Promise<void>;
  /** Replaces a conversation for migration or interrupted-exchange repair. */
  replace(session: SessionConversation): Promise<void>;
  /** Changes metadata without overwriting unrelated concurrent fields. */
  patch(input: { id: string; changes: Partial<Omit<Session, 'id'>> }): Promise<Session | undefined>;
  /** Deletes metadata and its transcript together. */
  delete(id: string): Promise<void>;
  /** Idempotently moves histories saved before message separation. */
  migrate(): Promise<void>;
}

/** A completed turn or an expected inability to proceed. */
export interface SessionResult {
  ok: boolean;
  sessionId: string;
  text?: string;
  error?: string;
  errorCode?: string;
  interrupted?: boolean;
}

/** Describes a new portable conversation. */
export interface SessionInput {
  modelId?: string;
  instructions?: string;
  policy?: string;
  context?: string;
  /** Keep shared context for collaborators when the caller supplies it as the user assignment. */
  contextInSystem?: boolean;
  runId?: string;
  parentId?: string;
  agentId?: string;
  messages?: ModelMessage[];
  sourceSessionId?: string;
  /** Keeps source history saved while presenting a compact checkpoint to the next attempt. */
  resumeSummary?: string;
  access?: SessionAccess;
}

/** Waiting may be unavailable without failing the caller's conversation. */
export interface SessionWaitResult {
  ok: boolean;
  session?: Session;
  error?: string;
  interrupted?: boolean;
}

/** Options apply to one invocation, not a role or a frozen workflow. */
export interface SessionTurn {
  sessionId: string;
  input: string;
  modelId?: string;
  workspace: string;
  projectId?: string;
  readOnly?: boolean;
  tools?: string[];
  schema?: unknown;
  signal?: AbortSignal;
  /** Maximum model-loop requests for this invocation; retries still consume the shared work budget. */
  maxRequests?: number;
  /** Reserves this many final requests inside maxRequests for an answer without tools. */
  reportRequests?: number;
}

/** A public conversation API independent of a particular loop implementation. */
export interface Sessions {
  /** Creates an idle conversation. */
  create(input?: SessionInput): Promise<SessionResult>;
  /** Reads conversation metadata without loading its transcript. */
  get(input: { id: string }): Promise<Session | undefined>;
  /** Reads a bounded page of portable messages. */
  history(input: SessionHistoryQuery): Promise<SessionHistory>;
  /** Waits for an active turn, then returns the saved conversation. */
  wait(input: { id: string; callerId?: string; signal?: AbortSignal }): Promise<SessionWaitResult>;
  /** Lists conversations, optionally by attempt. */
  list(input?: { runId?: string }): Promise<Session[]>;
  /** Marks turns abandoned by a previous server process interrupted. */
  recover(): Promise<void>;
  /** Removes an inactive conversation. */
  delete(input: { id: string }): Promise<boolean>;
  /** Executes a model/tool turn. */
  run(input: SessionTurn): Promise<SessionResult>;
  /** Changes the next model while keeping the conversation. */
  switchModel(input: { sessionId: string; modelId: string }): Promise<boolean>;
  /** Requests cancellation. */
  interrupt(input: { sessionId: string }): void;
  /** Cancels and joins active conversations before their owner or storage closes. */
  close(input?: { runId?: string }): Promise<void>;
}
