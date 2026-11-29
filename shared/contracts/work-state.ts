import type { WorkBudgetStatus } from './usage.ts';

/** An agent's explicit checkpoint; evidence and remaining questions are claims, not host verification. */
export interface WorkState {
  id: string;
  workId: string;
  revision: number;
  summary: string;
  openQuestions: string[];
  evidence: string[];
  nextCheck?: { reason: string; command?: string };
  updatedAt: string;
}

/** Replaces only the caller's checkpoint after an optimistic revision check. */
export interface WorkStateUpdate {
  sessionId: string;
  expectedRevision: number;
  summary: string;
  openQuestions: string[];
  evidence: string[];
  nextCheck?: { reason: string; command?: string };
}

/** A bounded view of checkpoints shared by one work lineage or standalone session family. */
export interface WorkStatePage {
  ok: boolean;
  own?: WorkState;
  /** Shared allocation at read time; concurrent participants may consume it immediately afterward. */
  budget?: WorkBudgetStatus;
  states: WorkState[];
  nextOffset?: number;
  error?: string;
}

/** Expected conflicts return the latest saved state for reconsideration. */
export interface WorkStateResult {
  ok: boolean;
  state?: WorkState;
  error?: string;
}

/** Checkpoints do not authorize execution, declare a run complete or require a fixed workflow. */
export interface WorkStates {
  /** Reads the caller's checkpoint and a page of related checkpoints without inference. */
  read(input: { sessionId: string; offset?: number }): Promise<WorkStatePage>;
  /** Saves the caller's full checkpoint without changing other participants' records. */
  update(input: WorkStateUpdate): Promise<WorkStateResult>;
}
