import type { LaunchOptions } from './preset.ts';
import type { RunReviewState } from './review.ts';
import type { ChangedFile } from './results.ts';
import type { CommandObservation } from './command.ts';
import type { WorkState } from './work-state.ts';

/** Host observations at a stop, not an agent's completion or acceptance claim. */
export interface RunCheckpoint {
  capturedAt: string;
  changes?: { files: ChangedFile[]; total: number; revision?: string };
  commands?: { total: number; succeeded: number; failed: number; items: (CommandObservation & { tool: string; sessionId: string })[] };
  unknownActions: { total: number; items: { tool: string; callId: string; sessionId: string }[] };
  /** Explicit agent notes remain claims, even when saved alongside host observations. */
  agentState?: WorkState;
  limitations: string[];
}

/** One isolated attempt at a task. A restart creates a new run linked to this one. */
export interface Run {
  id: string;
  taskId: string;
  title?: string;
  description?: string;
  projectId: string;
  sessionId: string;
  workspace: string;
  base: string;
  status: string;
  createdAt: string;
  finishedAt?: string;
  previousRunId?: string;
  budgetRootId?: string;
  result?: string;
  error?: string;
  errorCode?: string;
  checkpoint?: RunCheckpoint;
  options?: RunOptions;
  review?: RunReviewState;
}

/** Explicit overrides of application defaults for one attempt. */
export interface RunOptions extends LaunchOptions {
  tools?: string[];
  readOnly?: boolean;
  base?: string;
}

/** Expected inability to start work is returned to the caller. */
export interface RunResult {
  ok: boolean;
  run?: Run;
  error?: string;
}
