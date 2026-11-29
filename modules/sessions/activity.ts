import type { RecordStore } from '#modules/storage';
import type { Activity } from '#shared/contracts';

/** Stores activity independently of the current session and run records. */
export interface ActivityStore extends RecordStore<Activity> {}

/** Public history queries are independent of state restoration. */
export interface ActivityHistory {
  /** Returns observations for one session or run. */
  list(input?: { sessionId?: string; runId?: string }): Promise<Activity[]>;
  /** Appends a diagnostic observation. */
  append(input: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity>;
}
