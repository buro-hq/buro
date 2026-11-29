import type { RecordStore } from '#modules/storage';
import type { Task, TaskInput } from '#shared/contracts';

/** Stores tasks without owning runs, sessions, settings or agent definitions. */
export interface TaskStore extends RecordStore<Task> {}

/** Public task operations, also implementable by a future external module. */
export interface Tasks {
  /** Lists task definitions, optionally by project. */
  list(input?: { projectId?: string }): Promise<Task[]>;
  /** Finds a task without starting work. */
  get(input: { id: string }): Promise<Task | undefined>;
  /** Creates user intent. */
  create(input: TaskInput): Promise<Task>;
  /** Replaces editable task fields. */
  update(input: TaskInput & { id: string }): Promise<Task | undefined>;
  /** Removes the definition, preserving independent historical records. */
  delete(input: { id: string }): Promise<void>;
}
