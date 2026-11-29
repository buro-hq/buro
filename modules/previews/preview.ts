import type { RecordStore } from '#modules/storage';
import type { Preview, PreviewOutcome } from '#shared/contracts';

/** Preview metadata has its own storage; live process handles stay private. */
export interface PreviewStore extends RecordStore<Preview> {}

/** Optional previews outlive a model turn and are stopped by their owner or the application. */
export interface Previews {
  /** Lists saved process observations, including current output. */
  list(input?: { runId?: string }): Promise<Preview[]>;
  /** Reads one process observation. */
  get(input: { id: string }): Promise<Preview | undefined>;
  /** Runs a foreground server command with an allocated PORT and loopback HOST. */
  start(input: {
    runId: string;
    command: string;
    env?: Record<string, string>;
    port?: number;
  }): Promise<PreviewOutcome>;
  /** Stops and joins one preview. */
  stop(input: { id: string }): Promise<void>;
  /** Marks processes lost during a previous application exit without restarting them. */
  recover(): Promise<void>;
  /** Stops and joins all previews. */
  close(): Promise<void>;
}
