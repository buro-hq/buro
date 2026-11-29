import type { RecordStore } from '#modules/storage';
import type { Run, RunOptions, RunResult } from '#shared/contracts';

/** Owns attempts independently of task definitions and conversation history. */
export interface RunStore extends RecordStore<Run> {}

/** Each attempt has its own identity, files and conversation. */
export interface Runs {
  /** Lists attempts by task or project. */
  list(input?: { taskId?: string; projectId?: string; budgetRootId?: string }): Promise<Run[]>;
  /** Returns a saved attempt. */
  get(input: { id: string }): Promise<Run | undefined>;
  /** Starts independent work. */
  start(input: {
    taskId: string;
    options?: RunOptions;
    previousRunId?: string;
  }): Promise<RunResult>;
  /** Continues saved work in a new attempt. */
  retry(input: { id: string; options?: RunOptions }): Promise<RunResult>;
  /** Requests cancellation. */
  cancel(input: { id: string }): void;
  /** Waits for current work and reads its result. */
  wait(input: { id: string }): Promise<Run | undefined>;
  /** Marks abandoned attempts interrupted without replaying actions. */
  recover(): Promise<void>;
  /** Cancels and joins active work. */
  close(): Promise<void>;
}
