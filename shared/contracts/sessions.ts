import type { ModelMessage, ModelUsage } from '../../agent/contracts/model.ts';
import type { CommandObservation } from './command.ts';
import type { WorkBudgetStatus } from './usage.ts';

/** A portable conversation whose identity does not change when its model changes. */
export interface Session {
  id: string;
  runId?: string;
  parentId?: string;
  agentId?: string;
  modelId: string;
  instructions: string;
  policy?: string;
  /** Receipt owners explicitly carried with copied history. */
  receiptSources?: string[];
  /** Inherited exchanges stay saved; a retry projects this checkpoint instead of replaying them. */
  resume?: { historyEnd: number; summary: string };
  context?: string;
  messageCount: number;
  preview?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  result?: string;
  error?: string;
  errorCode?: string;
  usage?: ModelUsage;
  access?: SessionAccess;
}

/** Explicit access inherited by collaborators, unrelated to agent names or instructions. */
export interface SessionAccess {
  readOnly?: boolean;
  tools?: string[];
}

/** Shared conversation content with adapter provenance for private continuation data. */
export interface SessionMessage extends Omit<ModelMessage, 'continuation'> {
  id?: string;
  modelId?: string;
  observation?: {
    command?: CommandObservation;
    /** Frozen at this observation; later participants may consume more shared allowance. */
    budget?: WorkBudgetStatus;
    effect?: 'read' | 'write' | 'command';
    inputHash: string;
    resultHash: string;
    tree?: string;
    isError: boolean;
    exitCode?: number;
    repeats?: number;
  };
}

/** A bounded chronological page; cursors are stable message positions in this session. */
export interface SessionHistory {
  messages: SessionMessage[];
  start: number;
  total: number;
}

/** Selects recent history by default, or a window before/after a saved position. */
export interface SessionHistoryQuery {
  sessionId: string;
  before?: number;
  after?: number;
  limit?: number;
}

/** A diagnostic observation; it is not a command or a source of restored application state. */
export interface Activity {
  id: string;
  sessionId: string;
  runId?: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
}
