import type { LaunchOptions } from './preset.ts';
import type { RunReviewState } from './review.ts';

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
